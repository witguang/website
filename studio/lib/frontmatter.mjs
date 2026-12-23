/**
 * 极简 frontmatter 读写。
 *
 * 只覆盖本站内容实际用到的 YAML 子集：`key: value`、单行数组 `[a, b]`、
 * YAML 列表（`- a` 每行一个）、单/双引号字符串、true/false/null。
 * 刻意不引 YAML 依赖 —— 工作台要零依赖，`npm install` 之外不能有额外步骤。
 */

const KEY_RE = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/;
const BLOCK_START = /^---\r?\n/;
const BLOCK_END = /\r?\n---\r?\n?/;

export function unquote(raw) {
  const s = String(raw ?? '').trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  return s;
}

/** `[a, 'b, c', d]` → ['a', 'b, c', 'd'] */
function splitList(inner) {
  const items = [];
  let buf = '';
  let quote = null;

  for (const ch of inner) {
    if (quote) {
      buf += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === ',') {
      items.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim() !== '') items.push(buf);

  return items.map(unquote).filter((item) => item !== '');
}

function parseValue(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return '';
  if (s === '[]') return [];
  if (s.startsWith('[') && s.endsWith(']')) return splitList(s.slice(1, -1));
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  return unquote(s);
}

function parseBlock(block) {
  const data = {};
  const lines = block.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) continue;

    const match = KEY_RE.exec(line);
    if (!match) continue;

    const key = match[1];
    const rawValue = match[2];

    if (rawValue.trim() === '') {
      const items = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        i += 1;
        items.push(unquote(lines[i].replace(/^\s*-\s+/, '')));
      }
      data[key] = items;
    } else {
      data[key] = parseValue(rawValue);
    }
  }

  return data;
}

/**
 * @param {string} text 整个 Markdown 文件
 * @returns {{ data: Record<string, unknown>, body: string, hasFrontmatter: boolean }}
 */
export function parse(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  const start = BLOCK_START.exec(source);
  if (!start) return { data: {}, body: source, hasFrontmatter: false };

  const rest = source.slice(start[0].length);
  const end = BLOCK_END.exec(rest);
  if (!end) return { data: {}, body: source, hasFrontmatter: false };

  const data = parseBlock(rest.slice(0, end.index));
  const body = rest.slice(end.index + end[0].length).replace(/^\r?\n/, '');
  return { data, body, hasFrontmatter: true };
}

const NEEDS_QUOTE = /[:#[\]{}&*!|>'"%@`,]/;

export function quote(value) {
  const s = String(value ?? '');
  if (s === '') return "''";
  // 日期保持裸写，其余含特殊字符的才加引号
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (!NEEDS_QUOTE.test(s) && !/^\s|\s$/.test(s)) return s;
  return `'${s.replace(/'/g, "''")}'`;
}

/**
 * 按给定顺序输出字段；data 里多出来的键排在后面（空值不写）。
 * @param {Record<string, unknown>} data
 * @param {string[]} order
 */
export function stringify(data, order = []) {
  const lines = [];
  const write = (key) => {
    const value = data[key];
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) {
      lines.push(`${key}: [${value.map(quote).join(', ')}]`);
      return;
    }
    if (typeof value === 'boolean') {
      lines.push(`${key}: ${value ? 'true' : 'false'}`);
      return;
    }
    lines.push(`${key}: ${quote(value)}`);
  };

  const ordered = order.filter((key) => key in data);
  for (const key of ordered) write(key);

  for (const key of Object.keys(data)) {
    if (ordered.includes(key)) continue;
    const value = data[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    if (typeof value === 'string' && value === '') continue;
    write(key);
  }

  return lines.join('\n');
}

/** 组装成完整文件：frontmatter + 空行 + 正文。 */
export function document(data, body, order) {
  const fm = stringify(data, order);
  const cleanBody = String(body ?? '').replace(/\s+$/, '');
  return `---\n${fm}\n---\n\n${cleanBody}\n`;
}

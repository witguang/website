/**
 * 内容仓库：文章 / 想法 / 项目 / 回收站的读写。
 * 只碰这四个位置，写入前统一校验，避免工作台把仓库写坏。
 */
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HttpError } from './errors.mjs';
import { parse, document } from './frontmatter.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(here, '..', '..');
export const BLOG_DIR = path.join(ROOT, 'src', 'content', 'blog');
export const NOTES_DIR = path.join(ROOT, 'src', 'content', 'notes');
export const PROJECTS_FILE = path.join(ROOT, 'src', 'data', 'projects.ts');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DIST_DIR = path.join(ROOT, 'dist');
export const TRASH_DIR = path.join(ROOT, '.studio-trash');

const POST_ORDER = ['title', 'description', 'pubDate', 'updatedDate', 'tags', 'draft'];
const NOTE_ORDER = ['date', 'kind', 'title', 'tags', 'draft'];
const KINDS = ['一句话', '一段话', '小故事'];
const STATUS = ['进行中', '已上线', '维护中', '归档'];

const POST_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NOTE_SLUG_RE = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

const str = (value) => (value === undefined || value === null ? '' : String(value));
const arr = (value) => (Array.isArray(value) ? value.map((item) => str(item).trim()).filter(Boolean) : []);

function assertSlug(slug, kind) {
  const value = str(slug).trim();
  const re = kind === 'note' ? NOTE_SLUG_RE : POST_SLUG_RE;
  const hint =
    kind === 'note'
      ? '想法文件名要像 2026-12-23-some-thought（日期 + 小写别名）'
      : '文章文件名只能用英文小写、数字和连字符，例如 my-new-post';
  if (!value) throw new HttpError(400, '文件名不能为空');
  if (value.length > 90) throw new HttpError(400, '文件名太长了（上限 90 个字符）');
  if (!re.test(value)) throw new HttpError(400, hint);
  return value;
}

function normalizeDate(value, label) {
  const raw = str(value).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!match) throw new HttpError(400, `${label}要写成 2026-12-23 这种格式`);
  const iso = `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
    throw new HttpError(400, `${label}不是有效日期：${raw}`);
  }
  return iso;
}

function normalizeTags(value) {
  const list = Array.isArray(value) ? value : str(value).split(/[,，]/);
  const out = [];
  for (const item of list) {
    const tag = str(item).trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

export function countWords(text) {
  const source = str(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, ' ');
  const cjk = (source.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  const latin = source
    .replace(/[\u4e00-\u9fa5]/g, ' ')
    .split(/\s+/)
    .filter((word) => /\w/.test(word)).length;
  return cjk + latin;
}

export function plainText(body) {
  return str(body)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sortByDateDesc(list, pick) {
  return list.sort((a, b) => {
    const left = pick(a) || '';
    const right = pick(b) || '';
    if (left === right) return a.slug.localeCompare(b.slug);
    return right.localeCompare(left);
  });
}

/* -------------------------------------------------------------------------- */
/* 文章                                                                        */
/* -------------------------------------------------------------------------- */

export async function listPosts() {
  const files = (await fs.readdir(BLOG_DIR)).filter((file) => file.endsWith('.md'));
  const posts = [];

  for (const file of files) {
    const full = path.join(BLOG_DIR, file);
    const [raw, stat] = await Promise.all([fs.readFile(full, 'utf8'), fs.stat(full)]);
    const { data, body } = parse(raw);
    const slug = file.slice(0, -3);
    posts.push({
      slug,
      title: str(data.title).trim() || slug,
      description: str(data.description).trim(),
      pubDate: str(data.pubDate).slice(0, 10),
      updatedDate: str(data.updatedDate).slice(0, 10),
      tags: arr(data.tags),
      draft: data.draft === true,
      words: countWords(body),
      chars: body.replace(/\s/g, '').length,
      modified: stat.mtime.toISOString(),
      url: `/blog/${slug}/`,
    });
  }

  return sortByDateDesc(posts, (post) => post.pubDate);
}

export async function readPost(slug) {
  const safe = assertSlug(slug, 'post');
  const full = path.join(BLOG_DIR, `${safe}.md`);
  if (!fss.existsSync(full)) throw new HttpError(404, `找不到文章 ${safe}`);
  const raw = await fs.readFile(full, 'utf8');
  const { data, body } = parse(raw);
  return { kind: 'post', slug: safe, data, body };
}

export function normalizePostData(input) {
  const source = input && typeof input === 'object' ? input : {};
  const title = str(source.title).trim();
  const description = str(source.description).trim();
  if (!title) throw new HttpError(400, '标题不能为空');
  if (!description) throw new HttpError(400, '摘要不能为空（列表页和 RSS 都用它）');

  const pubDate = normalizeDate(source.pubDate, '发布日期');
  const updatedDate = str(source.updatedDate).trim() ? normalizeDate(source.updatedDate, '更新日期') : '';

  return {
    title,
    description,
    pubDate,
    ...(updatedDate ? { updatedDate } : {}),
    tags: normalizeTags(source.tags),
    draft: source.draft === true,
  };
}

export async function savePost({ slug, originalSlug, data, body }) {
  const target = assertSlug(slug, 'post');
  const normalized = normalizePostData(data);
  const file = path.join(BLOG_DIR, `${target}.md`);
  if (!file.startsWith(BLOG_DIR + path.sep)) throw new HttpError(400, '路径不合法');

  const original = str(originalSlug).trim() ? assertSlug(originalSlug, 'post') : '';
  if (original !== target && fss.existsSync(file)) {
    throw new HttpError(409, `已经有一篇叫 ${target} 的文章了，换个文件名`);
  }

  await fs.mkdir(BLOG_DIR, { recursive: true });
  await fs.writeFile(file, document(normalized, body, POST_ORDER), 'utf8');

  if (original && original !== target) {
    const oldFile = path.join(BLOG_DIR, `${original}.md`);
    if (fss.existsSync(oldFile)) await fs.unlink(oldFile);
  }

  return { kind: 'post', slug: target, url: `/blog/${target}/` };
}

/* -------------------------------------------------------------------------- */
/* 想法                                                                        */
/* -------------------------------------------------------------------------- */

export async function listNotes() {
  const files = (await fs.readdir(NOTES_DIR)).filter((file) => file.endsWith('.md'));
  const notes = [];

  for (const file of files) {
    const full = path.join(NOTES_DIR, file);
    const [raw, stat] = await Promise.all([fs.readFile(full, 'utf8'), fs.stat(full)]);
    const { data, body } = parse(raw);
    const slug = file.slice(0, -3);
    notes.push({
      slug,
      date: str(data.date).slice(0, 10),
      kind: str(data.kind).trim() || '一段话',
      title: str(data.title).trim(),
      tags: arr(data.tags),
      draft: data.draft === true,
      excerpt: plainText(body).slice(0, 80),
      chars: plainText(body).length,
      modified: stat.mtime.toISOString(),
      url: `/notes/#${slug}`,
    });
  }

  return sortByDateDesc(notes, (note) => note.date);
}

export async function readNote(slug) {
  const safe = assertSlug(slug, 'note');
  const full = path.join(NOTES_DIR, `${safe}.md`);
  if (!fss.existsSync(full)) throw new HttpError(404, `找不到想法 ${safe}`);
  const raw = await fs.readFile(full, 'utf8');
  const { data, body } = parse(raw);
  return { kind: 'note', slug: safe, data, body };
}

export function normalizeNoteData(input) {
  const source = input && typeof input === 'object' ? input : {};
  const date = normalizeDate(source.date, '日期');
  const kind = str(source.kind).trim() || '一段话';
  if (!KINDS.includes(kind)) throw new HttpError(400, `类型只能是：${KINDS.join(' / ')}`);
  const title = str(source.title).trim();

  return {
    date,
    kind,
    ...(title ? { title } : {}),
    tags: normalizeTags(source.tags),
    draft: source.draft === true,
  };
}

export async function saveNote({ slug, originalSlug, data, body }) {
  const target = assertSlug(slug, 'note');
  const normalized = normalizeNoteData(data);
  const file = path.join(NOTES_DIR, `${target}.md`);
  if (!file.startsWith(NOTES_DIR + path.sep)) throw new HttpError(400, '路径不合法');

  const original = str(originalSlug).trim() ? assertSlug(originalSlug, 'note') : '';
  if (original !== target && fss.existsSync(file)) {
    throw new HttpError(409, `已经有一条叫 ${target} 的想法了，换个文件名`);
  }

  await fs.mkdir(NOTES_DIR, { recursive: true });
  await fs.writeFile(file, document(normalized, body, NOTE_ORDER), 'utf8');

  if (original && original !== target) {
    const oldFile = path.join(NOTES_DIR, `${original}.md`);
    if (fss.existsSync(oldFile)) await fs.unlink(oldFile);
  }

  const warnings = [];
  if (!target.startsWith(normalized.date)) {
    warnings.push(`文件名日期（${target.slice(0, 10)}）和正文日期（${normalized.date}）不一样，锚点会按文件名走`);
  }

  return { kind: 'note', slug: target, url: `/notes/#${target}`, warnings };
}

/* -------------------------------------------------------------------------- */
/* 项目                                                                        */
/* -------------------------------------------------------------------------- */

export async function listProjects() {
  const url = `${pathToFileURL(PROJECTS_FILE).href}?v=${Date.now()}`;
  const mod = await import(url);
  return Array.isArray(mod.projects) ? mod.projects : [];
}

function normalizeProject(input, index) {
  const source = input && typeof input === 'object' ? input : {};
  const name = str(source.name).trim();
  const summary = str(source.summary).trim();
  const status = str(source.status).trim();
  const stack = normalizeTags(source.stack);
  const links = (Array.isArray(source.links) ? source.links : [])
    .map((link) => ({ label: str(link?.label).trim(), href: str(link?.href).trim() }))
    .filter((link) => link.label && link.href);

  if (!name) throw new HttpError(400, `第 ${index + 1} 个项目缺少名称`);
  if (!summary) throw new HttpError(400, `「${name}」缺少一句话简介`);
  if (!STATUS.includes(status)) throw new HttpError(400, `「${name}」的状态只能是：${STATUS.join(' / ')}`);

  return {
    name,
    summary,
    stack,
    status,
    ...(source.featured === true ? { featured: true } : {}),
    ...(links.length ? { links } : {}),
  };
}

function tsString(value) {
  const escaped = str(value)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, '\\n');
  return `'${escaped}'`;
}

/** 按仓库原有风格输出，避免每次保存都产生整片格式 diff。 */
function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6);
    width += wide ? 2 : 1;
  }
  return width;
}

function tsField(indent, key, value) {
  const line = `${indent}${key}: ${value},`;
  // 和 Prettier 默认的 80 列保持一致：太长就把值缩进到下一行
  return displayWidth(line) <= 80 ? line : `${indent}${key}:\n${indent}  ${value},`;
}

function formatProject(project) {
  const lines = [
    '  {',
    tsField('    ', 'name', tsString(project.name)),
    tsField('    ', 'summary', tsString(project.summary)),
    `    stack: [${project.stack.map(tsString).join(', ')}],`,
    `    status: ${tsString(project.status)},`,
  ];
  if (project.featured) lines.push('    featured: true,');
  if (project.links?.length) {
    lines.push('    links: [');
    for (const link of project.links) {
      lines.push(`      { label: ${tsString(link.label)}, href: ${tsString(link.href)} },`);
    }
    lines.push('    ],');
  }
  lines.push('  },');
  return lines.join('\n');
}

function formatProjects(projects) {
  if (!projects.length) return 'export const projects: Project[] = [];\n';
  return `export const projects: Project[] = [\n${projects.map(formatProject).join('\n')}\n];\n`;
}

export async function saveProjects(projects) {
  if (!Array.isArray(projects)) throw new HttpError(400, '项目数据应该是数组');
  const clean = projects.map((project, index) => normalizeProject(project, index));

  const raw = await fs.readFile(PROJECTS_FILE, 'utf8');
  const marker = 'export const projects';
  const index = raw.indexOf(marker);
  if (index < 0) throw new HttpError(500, 'projects.ts 的结构变了：找不到 export const projects');

  const prefix = `${raw.slice(0, index).replace(/\s+$/, '')}\n\n`;
  await fs.writeFile(PROJECTS_FILE, prefix + formatProjects(clean), 'utf8');

  return { count: clean.length };
}

/* -------------------------------------------------------------------------- */
/* 回收站                                                                      */
/* -------------------------------------------------------------------------- */

export async function listTrash() {
  let entries = [];
  try {
    entries = await fs.readdir(TRASH_DIR, { withFileTypes: true });
  } catch {
    return [];
  }

  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const meta = JSON.parse(await fs.readFile(path.join(TRASH_DIR, entry.name, 'meta.json'), 'utf8'));
      items.push({ ...meta, id: entry.name });
    } catch {
      /* 忽略坏掉的目录 */
    }
  }
  return items.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
}

export async function deleteContent(kind, slug) {
  if (kind !== 'post' && kind !== 'note') throw new HttpError(400, '只支持 post / note');
  const safe = assertSlug(slug, kind);
  const dir = kind === 'post' ? BLOG_DIR : NOTES_DIR;
  const full = path.join(dir, `${safe}.md`);
  if (!fss.existsSync(full)) throw new HttpError(404, '找不到这个文件');

  const raw = await fs.readFile(full, 'utf8');
  const { data } = parse(raw);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const id = `${stamp}-${safe}`;
  const trashDir = path.join(TRASH_DIR, id);

  await fs.mkdir(trashDir, { recursive: true });
  await fs.rename(full, path.join(trashDir, path.basename(full)));
  await fs.writeFile(
    path.join(trashDir, 'meta.json'),
    JSON.stringify(
      {
        id,
        kind,
        slug: safe,
        title: str(data.title).trim() || safe,
        original: path.relative(ROOT, full).split(path.sep).join('/'),
        deletedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    'utf8',
  );

  return { id };
}

export async function restoreTrash(id) {
  const safeId = str(id).trim();
  if (!safeId || safeId.includes('/') || safeId.includes('\\') || safeId.includes('..')) {
    throw new HttpError(400, '回收站条目 id 不合法');
  }

  const trashDir = path.join(TRASH_DIR, safeId);
  const metaPath = path.join(trashDir, 'meta.json');
  if (!fss.existsSync(metaPath)) throw new HttpError(404, '回收站里没有这一条');

  const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
  const dir = meta.kind === 'post' ? BLOG_DIR : NOTES_DIR;
  const fileName = path.basename(meta.original);
  const target = path.join(dir, fileName);

  if (fss.existsSync(target)) {
    throw new HttpError(409, '原位置已经有同名文件了，先在编辑器里处理它');
  }

  await fs.rename(path.join(trashDir, fileName), target);
  await fs.rm(trashDir, { recursive: true, force: true });
  return { kind: meta.kind, slug: meta.slug };
}

/* -------------------------------------------------------------------------- */
/* 版本信息                                                                    */
/* -------------------------------------------------------------------------- */

export async function buildInfo() {
  try {
    const raw = await fs.readFile(path.join(DIST_DIR, 'version.json'), 'utf8');
    const data = JSON.parse(raw);
    const stat = await fs.stat(path.join(DIST_DIR, 'index.html'));
    return {
      exists: true,
      commit: str(data.commit),
      builtAt: str(data.builtAt),
      mtime: stat.mtime.toISOString(),
    };
  } catch {
    return { exists: false };
  }
}

let liveCache = { at: 0, value: null };

/** 只取缓存，不触发网络请求 —— 首页渲染不能被线上探测拖慢。 */
export function liveVersionCached() {
  return liveCache.value;
}

export async function liveVersion(force = false) {
  const now = Date.now();
  if (!force && liveCache.value && now - liveCache.at < 60_000) return liveCache.value;

  let base = 'https://www.witguang.com';
  try {
    const mod = await import(`${pathToFileURL(path.join(ROOT, 'src', 'site.config.ts')).href}?v=${now}`);
    if (mod.site?.url) base = mod.site.url;
  } catch {
    /* 用默认域名兜底 */
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${base}/version.json`, {
      signal: controller.signal,
      headers: { 'cache-control': 'no-cache' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    liveCache = {
      at: now,
      value: { ok: true, url: base, commit: str(data.commit), builtAt: str(data.builtAt), checkedAt: new Date(now).toISOString() },
    };
  } catch (error) {
    liveCache = {
      at: now,
      value: { ok: false, url: base, error: error?.message || String(error), checkedAt: new Date(now).toISOString() },
    };
  } finally {
    clearTimeout(timer);
  }

  return liveCache.value;
}

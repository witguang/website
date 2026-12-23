/**
 * git 只读查询 + 发布动作。
 * 所有命令都在仓库根目录跑，输出原样回传给界面，方便对照。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..');

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, shell?: boolean, timeout?: number }} [opts]
 * @returns {Promise<{ ok: boolean, code: number, output: string, stdout: string, stderr: string, timedOut: boolean }>}
 */
export function run(command, args = [], opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: opts.cwd ?? ROOT,
      shell: Boolean(opts.shell),
      windowsHide: true,
      env: process.env,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = opts.timeout
      ? setTimeout(() => {
          timedOut = true;
          child.kill();
        }, opts.timeout)
      : null;

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      resolve({ ok: false, code: -1, output: error.message, stdout, stderr, timedOut });
    });

    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        ok: code === 0,
        code: code ?? -1,
        output: `${stdout}${stderr}`.trim(),
        stdout,
        stderr,
        timedOut,
      });
    });
  });
}

function parsePorcelain(text) {
  const changes = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2);
    let file = line.slice(3).trim();
    if (file.includes(' -> ')) file = file.split(' -> ').pop().trim();
    if (file.startsWith('"') && file.endsWith('"')) file = file.slice(1, -1);
    changes.push({
      code,
      file,
      untracked: code === '??',
      label: changeLabel(code),
    });
  }
  return changes;
}

function changeLabel(code) {
  if (code === '??') return '新增';
  if (code.includes('D')) return '删除';
  if (code.includes('R')) return '改名';
  if (code.includes('A')) return '新增';
  if (code.includes('M')) return '修改';
  return '变更';
}

export async function repoState() {
  const [branch, head, porcelain, counts, remote] = await Promise.all([
    run('git', ['rev-parse', '--abbrev-ref', 'HEAD']),
    run('git', ['rev-parse', '--short', 'HEAD']),
    run('git', ['status', '--porcelain=v1']),
    run('git', ['rev-list', '--left-right', '--count', '@{upstream}...HEAD']),
    run('git', ['remote', 'get-url', 'origin']),
  ]);

  const changes = parsePorcelain(porcelain.stdout);
  let ahead = 0;
  let behind = 0;
  if (counts.ok) {
    const [b, a] = counts.stdout.trim().split(/\s+/).map(Number);
    behind = Number.isFinite(b) ? b : 0;
    ahead = Number.isFinite(a) ? a : 0;
  }

  return {
    branch: branch.stdout.trim() || '未知',
    head: head.stdout.trim() || '',
    changes,
    dirty: changes.length > 0,
    ahead,
    behind,
    hasUpstream: counts.ok,
    remote: remote.stdout.trim() || '',
  };
}

export async function recentLog(limit = 8) {
  const result = await run('git', [
    'log',
    `-n${limit}`,
    '--date=short',
    '--pretty=format:%h%x09%ad%x09%s',
  ]);
  if (!result.ok) return [];
  return result.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, date, ...rest] = line.split('\t');
      return { hash, date, subject: rest.join('\t') };
    });
}

export async function diff() {
  const result = await run('git', ['--no-pager', 'diff', '--no-color', '--', '.']);
  const untracked = await run('git', ['ls-files', '--others', '--exclude-standard']);
  const untrackedFiles = untracked.ok ? untracked.stdout.split(/\r?\n/).filter(Boolean) : [];

  let text = result.stdout.trimEnd();
  if (untrackedFiles.length) {
    text += `${text ? '\n\n' : ''}# 未跟踪的新文件\n${untrackedFiles.map((f) => `+ ${f}`).join('\n')}`;
  }
  if (text.length > 200_000) text = `${text.slice(0, 200_000)}\n…（diff 太长，已截断）`;

  return {
    text: text || '（工作区没有改动）',
    files: untrackedFiles.length + (result.stdout ? 1 : 0),
    truncated: text.length >= 200_000,
  };
}

/**
 * 暂存全部改动 → 提交 → 推送。
 * 注意：.gitignore 已经排除了本地 agent 目录和回收站，不会被带进去。
 */
export async function publish(message, push = true) {
  const log = [];

  const add = await run('git', ['add', '-A']);
  log.push(`$ git add -A\n${add.output || '(无输出)'}`);
  if (!add.ok) return { ok: false, step: 'add', output: log.join('\n\n') };

  const commit = await run('git', ['commit', '-m', message]);
  log.push(`$ git commit -m "${message}"\n${commit.output || '(无输出)'}`);
  if (!commit.ok) {
    const nothing =
      /nothing to commit|no changes added|nothing added to commit/i.test(commit.output) ||
      /working tree clean/i.test(commit.output);
    return {
      ok: nothing,
      step: 'commit',
      nothingToCommit: nothing,
      output: log.join('\n\n'),
    };
  }

  if (push) {
    const pushed = await run('git', ['push'], { timeout: 120_000 });
    log.push(`$ git push\n${pushed.output || '(无输出)'}`);
    if (!pushed.ok) return { ok: false, step: 'push', output: log.join('\n\n') };
  }

  return { ok: true, step: 'done', output: log.join('\n\n') };
}

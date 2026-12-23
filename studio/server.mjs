#!/usr/bin/env node
/**
 * 内容工作台 —— 本地跑，只监听 127.0.0.1。
 *
 *   http://127.0.0.1:4322   工作台本体
 *   http://127.0.0.1:4323   最近一次构建产物的静态预览（先点「构建检查」）
 *
 * 零依赖：只用 Node 内置模块。所有写操作都在 studio/lib/store.mjs 里统一校验。
 */
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './lib/errors.mjs';
import * as store from './lib/store.mjs';
import * as git from './lib/git.mjs';
import { checkContent } from './lib/check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const UI_DIR = path.join(here, 'public');
const PORT = Number(process.env.STUDIO_PORT || 4322);
const PREVIEW_PORT = Number(process.env.STUDIO_PREVIEW_PORT || PORT + 1);
const HOST = '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJson(req, limit = 2_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '内容太大了（上限 2 MB）');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, '请求不是合法 JSON');
  }
}

function mime(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

async function serveStatic(root, pathname, res, { fallback404 = false } = {}) {
  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return false;
  }

  const target = path.resolve(root, `.${rel === '/' ? '/index.html' : rel}`);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return false;

  try {
    const stat = await fs.stat(target);
    if (stat.isDirectory()) return serveStatic(root, `${rel.replace(/\/$/, '')}/index.html`, res);

    const data = await fs.readFile(target);
    res.writeHead(200, {
      'Content-Type': mime(target),
      'Cache-Control': 'no-store',
      'Content-Length': data.length,
    });
    res.end(data);
    return true;
  } catch {
    if (!fallback404) return false;
    try {
      const data = await fs.readFile(path.join(root, '404.html'));
      res.writeHead(404, { 'Content-Type': MIME['.html'], 'Content-Length': data.length });
      res.end(data);
      return true;
    } catch {
      return false;
    }
  }
}

function actionsUrl(remote) {
  if (!remote) return '';
  const clean = remote
    .replace(/\.git$/, '')
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/^ssh:\/\/git@([^/]+)\//, 'https://$1/');
  return /^https?:\/\//.test(clean) ? `${clean}/actions` : '';
}

async function buildState() {
  const [posts, notes, projects, repo, recent, trash, build, live] = await Promise.all([
    store.listPosts(),
    store.listNotes(),
    store.listProjects(),
    git.repoState(),
    git.recentLog(8),
    store.listTrash(),
    store.buildInfo(),
    Promise.resolve(store.liveVersionCached()),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    repo: { ...repo, actionsUrl: actionsUrl(repo.remote) },
    posts,
    notes,
    projects,
    recent,
    trash,
    build,
    live,
    previewUrl: `http://${HOST}:${PREVIEW_PORT}`,
    devUrl: 'http://localhost:4321',
    counts: {
      posts: posts.length,
      drafts: posts.filter((post) => post.draft).length,
      notes: notes.length,
      noteDrafts: notes.filter((note) => note.draft).length,
      projects: projects.length,
    },
  };
}

async function handleApi(req, res, url) {
  const route = url.pathname;

  if (req.method === 'GET' && route === '/api/state') {
    return json(res, 200, await buildState());
  }

  if (req.method === 'GET' && route === '/api/content') {
    const kind = url.searchParams.get('kind');
    const slug = url.searchParams.get('slug');
    if (kind === 'post') return json(res, 200, await store.readPost(slug));
    if (kind === 'note') return json(res, 200, await store.readNote(slug));
    throw new HttpError(400, 'kind 只能是 post / note');
  }

  if (req.method === 'POST' && route === '/api/content/save') {
    const payload = await readJson(req);
    if (payload.kind !== 'post' && payload.kind !== 'note') {
      throw new HttpError(400, 'kind 只能是 post / note');
    }
    const result =
      payload.kind === 'note'
        ? await store.saveNote({
            slug: payload.slug,
            originalSlug: payload.originalSlug,
            data: payload.data,
            body: payload.body,
          })
        : await store.savePost({
            slug: payload.slug,
            originalSlug: payload.originalSlug,
            data: payload.data,
            body: payload.body,
          });
    return json(res, 200, { ok: true, ...result });
  }

  if (req.method === 'POST' && route === '/api/content/delete') {
    const payload = await readJson(req);
    return json(res, 200, { ok: true, ...(await store.deleteContent(payload.kind, payload.slug)) });
  }

  if (req.method === 'POST' && route === '/api/content/restore') {
    const payload = await readJson(req);
    return json(res, 200, { ok: true, ...(await store.restoreTrash(payload.id)) });
  }

  if (req.method === 'POST' && route === '/api/projects/save') {
    const payload = await readJson(req);
    return json(res, 200, { ok: true, ...(await store.saveProjects(payload.projects)) });
  }

  if (req.method === 'POST' && route === '/api/build') {
    const started = Date.now();
    // 直接调 astro 的 bin，不经过 npm shell —— 少一层进程，也没有 shell 转义问题
    const astroBin = path.join(store.ROOT, 'node_modules', 'astro', 'bin', 'astro.mjs');
    const result = await git.run(process.execPath, [astroBin, 'build'], { timeout: 180_000 });
    return json(res, 200, {
      ok: result.ok,
      code: result.code,
      timedOut: result.timedOut,
      durationMs: Date.now() - started,
      output: result.output || '(没有输出)',
    });
  }

  if (req.method === 'POST' && route === '/api/publish') {
    const payload = await readJson(req);
    const message = String(payload.message ?? '').trim();
    if (!message) throw new HttpError(400, '提交信息不能为空');
    if (message.length > 200) throw new HttpError(400, '提交信息太长了（上限 200 字）');
    const result = await git.publish(message, payload.push !== false);
    let hint = '';
    if (!result.ok) {
      if (/proxy/i.test(result.output)) {
        hint = '代理配置指向了没在运行的端口。见 MAINTENANCE 10.1.1：要么设回去，要么 git config --unset http.proxy。';
      } else if (/Could not connect|timed out|timeout/i.test(result.output)) {
        hint = '网络抖动。隔几秒再点一次发布；本地提交已经成功，重试只会补上推送。';
      }
    }
    return json(res, 200, { ...result, hint });
  }

  if (req.method === 'GET' && route === '/api/diff') {
    return json(res, 200, await git.diff());
  }

  if (req.method === 'GET' && route === '/api/check') {
    return json(res, 200, await checkContent());
  }

  if (req.method === 'GET' && route === '/api/live') {
    return json(res, 200, await store.liveVersion(true));
  }

  throw new HttpError(404, `没有这个接口：${route}`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
      return;
    }
    if (await serveStatic(UI_DIR, url.pathname, res)) return;
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const status = error instanceof HttpError ? error.status : 500;
    json(res, status, { error: error?.message || '服务器内部错误' });
  }
});

const previewServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  const pathname = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    if (await serveStatic(store.DIST_DIR, pathname, res, { fallback404: true })) return;
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<!doctype html><meta charset="utf-8"><body style="font:16px system-ui;padding:48px">' +
        '<h1>还没有构建产物</h1><p>回到工作台点一下「构建检查」，再来刷新这里。</p></body>',
    );
  } catch (error) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(String(error?.message || error));
  }
});

function listen(instance, port, label) {
  return new Promise((resolve, reject) => {
    instance.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        reject(new Error(`${label}端口 ${port} 已被占用。换个端口：$env:STUDIO_PORT=4400; npm run studio`));
        return;
      }
      reject(error);
    });
    instance.listen(port, HOST, () => resolve());
  });
}

async function main() {
  await listen(server, PORT, '工作台');
  try {
    await listen(previewServer, PREVIEW_PORT, '预览');
  } catch (error) {
    console.warn(`[警告] ${error.message}（预览功能不可用，其余照常）`);
  }

  console.log('');
  console.log('  内容工作台  ' + `http://${HOST}:${PORT}`);
  console.log('  构建预览    ' + `http://${HOST}:${PREVIEW_PORT}`);
  console.log('  仓库        ' + git.ROOT);
  console.log('');
  console.log('  Ctrl+C 退出');
  console.log('');
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});

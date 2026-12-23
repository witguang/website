/**
 * 内容体检：只看「构建不会报错、但线上会出问题」的事。
 * 典型是死链——Astro 不会因为链接指向不存在的文章而失败。
 */
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as store from './store.mjs';

const DAY = 86_400_000;
const STALE_DRAFT_DAYS = 21;
const LINK_RE = /\]\((\/[^)\s]+)\)/g;

async function loadTags() {
  try {
    const mod = await import(`${pathToFileURL(path.join(store.ROOT, 'src', 'lib', 'tags.ts')).href}?v=${Date.now()}`);
    return { tagSlug: typeof mod.tagSlug === 'function' ? mod.tagSlug : null };
  } catch {
    return { tagSlug: null };
  }
}

function listLinks(body) {
  const found = [];
  let match;
  LINK_RE.lastIndex = 0;
  while ((match = LINK_RE.exec(body)) !== null) found.push(match[1]);
  return found;
}

function push(issues, level, scope, message) {
  issues.push({ level, scope, message });
}

export async function checkContent() {
  const issues = [];
  const [posts, notes, projects, tags] = await Promise.all([
    store.listPosts(),
    store.listNotes(),
    store.listProjects(),
    loadTags(),
  ]);

  const postSlugs = new Set(posts.map((post) => post.slug));
  const noteSlugs = new Set(notes.map((note) => note.slug));
  const usedTags = new Set();
  for (const item of [...posts, ...notes]) for (const tag of item.tags) usedTags.add(tag);

  const tagSlugs = new Set();
  if (tags.tagSlug) for (const tag of usedTags) tagSlugs.add(tags.tagSlug(tag));

  const now = Date.now();

  /* 文章 ---------------------------------------------------------------- */
  for (const post of posts) {
    const { body } = await store.readPost(post.slug);
    const scope = `文章「${post.title}」`;

    for (const link of listLinks(body)) {
      if (link.startsWith('/blog/')) {
        const slug = link.slice('/blog/'.length).split(/[/#?]/)[0];
        if (slug && !postSlugs.has(slug)) push(issues, 'error', scope, `链接 ${link} 指向不存在的文章`);
      } else if (link.startsWith('/notes/')) {
        const anchor = link.includes('#') ? link.split('#')[1] : '';
        if (anchor && !noteSlugs.has(anchor)) push(issues, 'error', scope, `链接 ${link} 指向不存在的想法`);
      } else if (link.startsWith('/tags/')) {
        const slug = link.slice('/tags/'.length).split('/')[0];
        if (slug && tagSlugs.size && !tagSlugs.has(slug)) {
          push(issues, 'warn', scope, `标签页 ${link} 可能不存在（没有内容用这个标签）`);
        }
      } else if (link.startsWith('/images/')) {
        const file = path.join(store.PUBLIC_DIR, link.slice(1).split('?')[0]);
        if (!fss.existsSync(file)) push(issues, 'error', scope, `图片 ${link} 不存在（public/ 下找不到）`);
      }
    }

    if (post.draft) {
      const age = Math.floor((now - new Date(`${post.pubDate}T00:00:00Z`).getTime()) / DAY);
      if (Number.isFinite(age) && age > STALE_DRAFT_DAYS) {
        push(issues, 'info', scope, `草稿已经放了 ${age} 天，要么发布要么删掉`);
      }
    }

    if (post.pubDate && new Date(`${post.pubDate}T00:00:00Z`).getTime() > now) {
      push(issues, 'warn', scope, `发布日期 ${post.pubDate} 在未来，列表里会排到最前面`);
    }

    if (post.description.length > 160) {
      push(issues, 'info', scope, '摘要超过 160 字，搜索结果里会被截断');
    }

    if (!post.tags.length) push(issues, 'info', scope, '没有标签，不会出现在任何标签页里');
    if (!post.words) push(issues, 'error', scope, '正文是空的');
  }

  /* 想法 ---------------------------------------------------------------- */
  for (const note of notes) {
    const { body } = await store.readNote(note.slug);
    const scope = `想法「${note.title || note.excerpt.slice(0, 12) || note.slug}」`;

    for (const link of listLinks(body)) {
      if (link.startsWith('/blog/')) {
        const slug = link.slice('/blog/'.length).split(/[/#?]/)[0];
        if (slug && !postSlugs.has(slug)) push(issues, 'error', scope, `链接 ${link} 指向不存在的文章`);
      } else if (link.startsWith('/images/')) {
        const file = path.join(store.PUBLIC_DIR, link.slice(1).split('?')[0]);
        if (!fss.existsSync(file)) push(issues, 'error', scope, `图片 ${link} 不存在`);
      }
    }

    const fileDate = note.slug.slice(0, 10);
    if (note.date && fileDate !== note.date) {
      push(issues, 'warn', scope, `文件名日期（${fileDate}）和正文日期（${note.date}）不一致，锚点按文件名走`);
    }

    if (!note.chars) push(issues, 'error', scope, '正文是空的');
    if (note.chars > 800) push(issues, 'info', scope, '这么长更像文章，考虑放到 /blog/');
  }

  /* 标签 ---------------------------------------------------------------- */
  if (tags.tagSlug) {
    const unmapped = [...usedTags].filter((tag) => tags.tagSlug(tag).startsWith('t-'));
    if (unmapped.length) {
      push(
        issues,
        'info',
        '标签',
        `这些标签没有中文映射，地址是哈希：${unmapped.join('、')}（想改就加到 src/lib/tags.ts）`,
      );
    }
  }

  /* 项目 ---------------------------------------------------------------- */
  const names = new Set();
  for (const project of projects) {
    if (names.has(project.name)) push(issues, 'warn', '项目', `项目名重复：${project.name}`);
    names.add(project.name);
    if (!project.links?.length) push(issues, 'info', `项目「${project.name}」`, '没有链接，卡片点不进去');
  }

  const order = { error: 0, warn: 1, info: 2 };
  issues.sort((a, b) => order[a.level] - order[b.level]);

  return {
    checkedAt: new Date().toISOString(),
    counts: {
      error: issues.filter((item) => item.level === 'error').length,
      warn: issues.filter((item) => item.level === 'warn').length,
      info: issues.filter((item) => item.level === 'info').length,
    },
    issues,
  };
}

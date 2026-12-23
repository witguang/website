/* 内容工作台前端：无框架，状态全在内存里，服务端是唯一事实来源。 */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]),
  );

const S = {
  state: null,
  view: 'overview',
  editor: null,
  projects: null,
  check: null,
  pendingDelete: null,
};

/* ---------------------------------------------------------------- 网络 */

async function api(path, body) {
  const options = body === undefined
    ? undefined
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

async function refresh({ toastMessage } = {}) {
  S.state = await api('/api/state');
  S.projects = null;
  render();
  if (toastMessage) toast(toastMessage);
}

/* ---------------------------------------------------------------- 通用 UI */

let toastTimer = null;

function toast(message, kind = 'ok') {
  const box = $('#toasts');
  box.innerHTML = `<div class="toast ${kind}">${esc(message)}</div>`;
  if (toastTimer) clearTimeout(toastTimer);
  if (kind !== 'progress') {
    toastTimer = setTimeout(() => {
      box.innerHTML = '';
    }, 3200);
  }
}

function showConsole(title, body) {
  $('#console').hidden = false;
  $('#console-title').textContent = title;
  $('#console-body').textContent = body;
}

function openModal({ title, body, actions }) {
  $('#overlay').hidden = false;
  const modal = $('#modal');
  modal.hidden = false;
  modal.innerHTML = `
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header><h2>${esc(title)}</h2><button class="btn ghost tiny" data-action="close-modal">✕</button></header>
      <div class="modal-body">${body}</div>
      <footer>${actions
        .map((item) => `<button class="btn ${item.class || ''}" data-action="${esc(item.action)}">${esc(item.label)}</button>`)
        .join('')}</footer>
    </div>`;
}

function closeModal() {
  $('#overlay').hidden = true;
  const modal = $('#modal');
  modal.hidden = true;
  modal.innerHTML = '';
}

function today() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

function formatTime(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

function shortCommit(value) {
  return value ? String(value).slice(0, 7) : '';
}

/* ---------------------------------------------------------------- 渲染 */

function render() {
  if (!S.state) return;
  captureEditorForm();
  renderChips();
  renderNav();

  const main = $('#main');
  if (S.editor) {
    main.innerHTML = editorHTML();
    updateWordCount();
    return;
  }

  switch (S.view) {
    case 'posts':
      main.innerHTML = listHTML('post');
      break;
    case 'notes':
      main.innerHTML = listHTML('note');
      break;
    case 'projects':
      if (!S.projects) S.projects = structuredClone(S.state.projects);
      main.innerHTML = projectsHTML();
      break;
    case 'trash':
      main.innerHTML = trashHTML();
      break;
    default:
      main.innerHTML = overviewHTML();
  }
}

/**
 * 重新渲染前把编辑器里未保存的输入收回 S.editor，
 * 否则点「构建检查」「刷新」会把正在写的内容冲掉。
 */
function captureEditorForm() {
  const form = $('#ed-form');
  if (!form || !S.editor) return;

  const values = Object.fromEntries(new FormData(form).entries());
  const isPost = S.editor.kind === 'post';
  const tags = String(values.tags ?? '')
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
  const draft = form.querySelector('[name="draft"]').checked;

  S.editor.slug = String(values.slug ?? '');
  S.editor.body = String(values.body ?? '');
  S.editor.data = isPost
    ? {
        ...S.editor.data,
        title: values.title,
        description: values.description,
        pubDate: values.pubDate,
        updatedDate: values.updatedDate,
        tags,
        draft,
      }
    : { ...S.editor.data, date: values.date, kind: values.kind, title: values.title, tags, draft };
}

function renderChips() {
  const { repo, build, live } = S.state;
  const chips = [`<span class="chip"><span class="muted">分支</span> ${esc(repo.branch)}</span>`];

  if (repo.head) chips.push(`<span class="chip mono">${esc(repo.head)}</span>`);
  if (repo.ahead) chips.push(`<span class="chip warn">↑ ${repo.ahead} 未推送</span>`);
  if (repo.behind) chips.push(`<span class="chip warn">↓ ${repo.behind} 待拉取</span>`);
  chips.push(
    repo.dirty
      ? `<span class="chip warn">${repo.changes.length} 个改动</span>`
      : `<span class="chip ok">工作区干净</span>`,
  );

  if (build.exists) chips.push(`<span class="chip" title="上次构建">构建 ${esc(shortCommit(build.commit))}</span>`);
  if (live?.ok) chips.push(`<span class="chip" title="线上版本">线上 ${esc(shortCommit(live.commit))}</span>`);

  $('#chips').innerHTML = chips.join('');
}

function renderNav() {
  const { counts } = S.state;
  const items = [
    { id: 'overview', label: '总览' },
    { id: 'posts', label: '文章', count: counts.posts },
    { id: 'notes', label: '想法', count: counts.notes },
    { id: 'projects', label: '项目', count: counts.projects },
    { id: 'trash', label: '回收站', count: S.state.trash.length },
  ];

  $('#nav').innerHTML = `
    ${items
      .map(
        (item) => `
      <button class="nav-item ${S.view === item.id && !S.editor ? 'active' : ''}" data-view="${item.id}">
        <span>${item.label}</span>
        ${item.count !== undefined ? `<span class="count">${item.count}</span>` : ''}
      </button>`,
      )
      .join('')}
    <div class="nav-foot">
      <button class="btn ghost tiny" data-action="refresh">刷新数据</button>
      <a class="btn ghost tiny" href="${esc(S.state.devUrl)}" target="_blank" rel="noreferrer">本地站点</a>
    </div>`;
}

/* ---------------------------------------------------------------- 总览 */

function overviewHTML() {
  const { counts, repo, build, live, posts, notes, recent } = S.state;
  const words = posts.reduce((sum, post) => sum + post.words, 0);

  const liveMatch = live?.ok && repo.head && String(live.commit).startsWith(repo.head);
  const buildMatch = build.exists && repo.head && String(build.commit).startsWith(repo.head);

  return `
    <section class="page-head">
      <div>
        <h1>总览</h1>
        <p class="muted">内容在 <code>src/content/</code>，改完先「构建检查」，再「发布」。</p>
      </div>
      <div class="row-actions">
        <button class="btn" data-action="new" data-kind="post">写文章</button>
        <button class="btn" data-action="new" data-kind="note">记想法</button>
      </div>
    </section>

    <div class="stats">
      ${statCard('文章', counts.posts, counts.drafts ? `${counts.drafts} 篇草稿` : '全部已发布')}
      ${statCard('想法', counts.notes, counts.noteDrafts ? `${counts.noteDrafts} 条草稿` : '全部已发布')}
      ${statCard('项目', counts.projects, 'projects.ts')}
      ${statCard('字数', words.toLocaleString('zh-CN'), '已发布 + 草稿')}
    </div>

    <div class="grid-2">
      <section class="card">
        <header class="card-head">
          <h2>版本</h2>
          <button class="btn tiny" data-action="live">检查线上</button>
        </header>
        <div class="vrow"><span class="muted">本地</span><code>${esc(repo.head || '—')}</code>
          <span class="small ${repo.dirty ? 'warn-text' : 'muted'}">${repo.dirty ? `${repo.changes.length} 个改动未提交` : '已提交'}</span></div>
        <div class="vrow"><span class="muted">构建</span><code>${build.exists ? esc(shortCommit(build.commit)) : '未构建'}</code>
          <span class="small ${buildMatch ? 'ok-text' : 'warn-text'}">${build.exists ? (buildMatch ? '与本地一致' : '比本地旧') : '还没跑过构建'}</span></div>
        <div class="vrow"><span class="muted">线上</span><code>${live?.ok ? esc(shortCommit(live.commit)) : '未检查'}</code>
          <span class="small ${liveMatch ? 'ok-text' : 'warn-text'}">${live ? (live.ok ? (liveMatch ? '与本地一致' : '线上是旧版本') : '连不上') : '点右上角检查'}</span></div>
        ${build.exists ? `<p class="muted small">上次构建：${esc(formatTime(build.builtAt))}</p>` : ''}
      </section>

      <section class="card">
        <header class="card-head">
          <h2>体检</h2>
          <button class="btn tiny" data-action="check">${S.check ? '重新检查' : '开始检查'}</button>
        </header>
        ${checkHTML()}
      </section>
    </div>

    <section class="card">
      <header class="card-head">
        <h2>工作区</h2>
        <button class="btn tiny" data-action="diff">看 diff</button>
      </header>
      ${changesHTML(repo)}
    </section>

    <div class="grid-2">
      <section class="card">
        <header class="card-head"><h2>最近提交</h2>
          ${repo.actionsUrl ? `<a class="btn tiny" href="${esc(repo.actionsUrl)}" target="_blank" rel="noreferrer">Actions</a>` : ''}
        </header>
        <ol class="commits">
          ${recent.map((item) => `<li><code>${esc(item.hash)}</code><span class="muted small">${esc(item.date)}</span><span>${esc(item.subject)}</span></li>`).join('') || '<li class="muted">还没有提交</li>'}
        </ol>
      </section>

      <section class="card">
        <header class="card-head"><h2>最近内容</h2></header>
        <ul class="commits">
          ${posts.slice(0, 3).map((post) => `<li><span class="badge ${post.draft ? 'draft' : 'live'}">${post.draft ? '草稿' : '文章'}</span><span>${esc(post.title)}</span></li>`).join('')}
          ${notes.slice(0, 3).map((note) => `<li><span class="badge note">想法</span><span>${esc(note.title || note.excerpt || note.slug)}</span></li>`).join('')}
        </ul>
      </section>
    </div>`;
}

function statCard(label, value, hint) {
  return `<div class="card stat"><span class="muted small">${label}</span><strong>${value}</strong><span class="muted small">${esc(hint)}</span></div>`;
}

function checkHTML() {
  if (!S.check) {
    return `<p class="muted small">检查死链、草稿、日期和标签 —— 这些是构建不会报错、但线上会出问题的地方。</p>`;
  }
  const { counts, issues, checkedAt } = S.check;
  if (!issues.length) {
    return `<p class="ok-text">没有发现问题 · ${esc(formatTime(checkedAt))}</p>`;
  }
  return `<p class="muted small">${counts.error} 个错误 · ${counts.warn} 个提醒 · ${counts.info} 条建议</p>
    <ul class="issues">
      ${issues
        .map(
          (issue) => `<li class="issue ${issue.level}">
            <span class="badge ${issue.level}">${issue.level === 'error' ? '错误' : issue.level === 'warn' ? '提醒' : '建议'}</span>
            <span class="scope">${esc(issue.scope)}</span>
            <span>${esc(issue.message)}</span>
          </li>`,
        )
        .join('')}
    </ul>`;
}

function changesHTML(repo) {
  if (!repo.changes.length) return '<p class="muted small">没有未提交的改动。</p>';
  return `<ul class="changes">
    ${repo.changes
      .map(
        (change) => `<li><span class="badge change">${esc(change.label)}</span><code>${esc(change.file)}</code></li>`,
      )
      .join('')}
  </ul>`;
}

/* ---------------------------------------------------------------- 列表 */

function listHTML(kind) {
  if (kind === 'post') {
    const posts = S.state.posts;
    return `
      <section class="page-head">
        <div><h1>文章 <span class="muted">${posts.length}</span></h1>
          <p class="muted">文件名决定网址；<code>draft: true</code> 的不会发布。</p></div>
        <div class="row-actions"><button class="btn primary" data-action="new" data-kind="post">新建文章</button></div>
      </section>
      <div class="card list">
        ${posts.map((post) => postRow(post)).join('') || '<p class="empty muted">还没有文章。</p>'}
      </div>`;
  }

  const notes = S.state.notes;
  return `
    <section class="page-head">
      <div><h1>想法 <span class="muted">${notes.length}</span></h1>
        <p class="muted">短内容，全部排在 <code>/notes/</code> 一条时间线上。</p></div>
      <div class="row-actions"><button class="btn primary" data-action="new" data-kind="note">记一条</button></div>
    </section>
    <div class="card list">
      ${notes.map((note) => noteRow(note)).join('') || '<p class="empty muted">还没有想法。</p>'}
    </div>`;
}

function previewLink(kind, item) {
  if (item.draft) {
    return `<a class="btn tiny" href="${esc(S.state.devUrl + item.url)}" target="_blank" rel="noreferrer" title="草稿只在 dev 里可见，先 npm run dev">dev 预览</a>`;
  }
  return `<a class="btn tiny" href="${esc(S.state.previewUrl + item.url)}" target="_blank" rel="noreferrer" title="最近一次构建产物">预览</a>`;
}

function postRow(post) {
  return `
    <article class="row ${post.draft ? 'is-draft' : ''}">
      <div class="row-main">
        <button class="link" data-action="edit" data-kind="post" data-slug="${esc(post.slug)}">${esc(post.title)}</button>
        <div class="meta">${esc(post.pubDate)} · ${post.words} 字 · ${esc(post.tags.join(' / ') || '无标签')}</div>
      </div>
      <div>${post.draft ? '<span class="badge draft">草稿</span>' : '<span class="badge live">已发布</span>'}</div>
      <div class="row-actions">
        ${previewLink('post', post)}
        <button class="btn tiny danger" data-action="delete" data-kind="post" data-slug="${esc(post.slug)}">删除</button>
      </div>
    </article>`;
}

function noteRow(note) {
  return `
    <article class="row ${note.draft ? 'is-draft' : ''}">
      <div class="row-main">
        <button class="link" data-action="edit" data-kind="note" data-slug="${esc(note.slug)}">
          ${esc(note.title || note.excerpt || note.slug)}
        </button>
        <div class="meta">${esc(note.date)} · ${esc(note.kind)} · ${note.chars} 字 · ${esc(note.tags.join(' / ') || '无标签')}</div>
      </div>
      <div>${note.draft ? '<span class="badge draft">草稿</span>' : '<span class="badge live">已发布</span>'}</div>
      <div class="row-actions">
        ${previewLink('note', note)}
        <button class="btn tiny danger" data-action="delete" data-kind="note" data-slug="${esc(note.slug)}">删除</button>
      </div>
    </article>`;
}

/* ---------------------------------------------------------------- 项目 */

function projectsHTML() {
  const projects = S.projects ?? S.state.projects;
  return `
    <section class="page-head">
      <div><h1>项目 <span class="muted">${projects.length}</span></h1>
        <p class="muted">写回 <code>src/data/projects.ts</code>；勾了「精选」的会出现在主页。</p></div>
      <div class="row-actions">
        <button class="btn" data-action="project-add">添加一个</button>
        <button class="btn primary" data-action="project-save">保存全部</button>
      </div>
    </section>
    <div class="projects">
      ${projects.map((project, index) => projectCard(project, index)).join('') || '<p class="empty muted">还没有项目。</p>'}
    </div>`;
}

function projectCard(project, index) {
  const links = (project.links ?? []).map((link) => `${link.label}|${link.href}`).join('\n');
  return `
    <section class="card project" data-index="${index}">
      <header class="project-head">
        <input data-field="name" value="${esc(project.name ?? '')}" placeholder="项目名" />
        <button class="btn tiny danger" data-action="project-remove" data-index="${index}">删除</button>
      </header>
      <label>一句话简介
        <textarea data-field="summary" rows="2" placeholder="这个项目是做什么的">${esc(project.summary ?? '')}</textarea>
      </label>
      <div class="inline">
        <label>状态
          <select data-field="status">
            ${['进行中', '已上线', '维护中', '归档']
              .map((status) => `<option ${project.status === status ? 'selected' : ''}>${status}</option>`)
              .join('')}
          </select>
        </label>
        <label>技术栈（逗号分隔）
          <input data-field="stack" value="${esc((project.stack ?? []).join(', '))}" />
        </label>
        <label class="check"><input type="checkbox" data-field="featured" ${project.featured ? 'checked' : ''} /> 主页精选</label>
      </div>
      <label>链接（每行 <code>文字|网址</code>）
        <textarea data-field="links" rows="2" placeholder="GitHub|https://github.com/...">${esc(links)}</textarea>
      </label>
    </section>`;
}

function collectProjects() {
  return $$('.project').map((card) => {
    const field = (name) => card.querySelector(`[data-field="${name}"]`);
    const links = field('links')
      .value.split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [label, href] = line.split('|').map((part) => part.trim());
        return { label, href };
      })
      .filter((link) => link.label && link.href);

    return {
      name: field('name').value.trim(),
      summary: field('summary').value.trim(),
      stack: field('stack').value.split(/[,，]/).map((part) => part.trim()).filter(Boolean),
      status: field('status').value,
      featured: field('featured').checked,
      ...(links.length ? { links } : {}),
    };
  });
}

/* ---------------------------------------------------------------- 回收站 */

function trashHTML() {
  const items = S.state.trash;
  return `
    <section class="page-head">
      <div><h1>回收站 <span class="muted">${items.length}</span></h1>
        <p class="muted">删除的内容先放这里，还原后回到原来的位置。</p></div>
    </section>
    <div class="card list">
      ${items
        .map(
          (item) => `
        <article class="row">
          <div class="row-main">
            <span class="link-static">${esc(item.title)}</span>
            <div class="meta">${item.kind === 'post' ? '文章' : '想法'} · ${esc(item.original)} · ${esc(formatTime(item.deletedAt))}</div>
          </div>
          <div><span class="badge change">已删除</span></div>
          <div class="row-actions"><button class="btn tiny" data-action="restore" data-id="${esc(item.id)}">还原</button></div>
        </article>`,
        )
        .join('') || '<p class="empty muted">回收站是空的。</p>'}
    </div>`;
}

/* ---------------------------------------------------------------- 编辑器 */

function editorHTML() {
  const editor = S.editor;
  const isPost = editor.kind === 'post';
  const data = editor.data;
  const tags = Array.isArray(data.tags) ? data.tags.join(', ') : data.tags ?? '';
  const item = { draft: data.draft === true, url: isPost ? `/blog/${editor.slug}/` : `/notes/#${editor.slug}` };
  const preview = editor.isNew ? '' : previewLink(editor.kind, item);

  return `
    <section class="page-head">
      <div>
        <h1>${editor.isNew ? '新建' : '编辑'}${isPost ? '文章' : '想法'}</h1>
        <p class="muted">${isPost ? `/blog/${esc(editor.slug)}/` : `/notes/#${esc(editor.slug)}`} · 保存后要构建一次才会出现在预览里</p>
      </div>
      <div class="row-actions">${preview}${editor.isNew ? '' : `<button class="btn danger" data-action="delete-current">删除</button>`}</div>
    </section>

    <form id="ed-form" class="editor" autocomplete="off">
      <div class="editor-grid">
        <section class="card fields">
          <label>文件名（决定网址）
            <input name="slug" value="${esc(editor.slug)}" spellcheck="false" placeholder="${isPost ? 'my-new-post' : '2026-12-23-some-thought'}" />
          </label>

          ${
            isPost
              ? `
            <label>标题<input name="title" value="${esc(data.title ?? '')}" required /></label>
            <label>摘要<textarea name="description" rows="3" required>${esc(data.description ?? '')}</textarea></label>
            <div class="inline">
              <label>发布日期<input type="date" name="pubDate" value="${esc(String(data.pubDate ?? '').slice(0, 10))}" required /></label>
              <label>更新日期<input type="date" name="updatedDate" value="${esc(String(data.updatedDate ?? '').slice(0, 10))}" /></label>
            </div>`
              : `
            <div class="inline">
              <label>日期<input type="date" name="date" value="${esc(String(data.date ?? '').slice(0, 10))}" required /></label>
              <label>类型
                <select name="kind">
                  ${['一句话', '一段话', '小故事']
                    .map((kind) => `<option ${(data.kind ?? '一段话') === kind ? 'selected' : ''}>${kind}</option>`)
                    .join('')}
                </select>
              </label>
            </div>
            <label>标题（可选）<input name="title" value="${esc(data.title ?? '')}" /></label>`
          }

          <label>标签（逗号分隔）<input name="tags" value="${esc(tags)}" /></label>
          <label class="check"><input type="checkbox" name="draft" ${data.draft ? 'checked' : ''} /> 草稿（构建时不发布）</label>
        </section>

        <section class="card bodycol">
          <div class="body-head"><span>正文（Markdown）</span><span class="muted small" id="wordcount"></span></div>
          <textarea name="body" spellcheck="false">${esc(editor.body ?? '')}</textarea>
        </section>
      </div>

      <div class="editor-foot">
        <span class="muted small" id="ed-hint"></span>
        <span class="spacer"></span>
        <button type="button" class="btn" data-action="cancel">取消</button>
        <button type="button" class="btn primary" data-action="save">保存</button>
        ${editor.isNew ? '' : '<button type="button" class="btn" data-action="save-build">保存并构建预览</button>'}
      </div>
    </form>`;
}

function updateWordCount() {
  const textarea = $('#ed-form textarea[name="body"]');
  const label = $('#wordcount');
  if (!textarea || !label) return;
  const text = textarea.value.replace(/```[\s\S]*?```/g, ' ');
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) ?? []).length;
  const latin = text.replace(/[\u4e00-\u9fa5]/g, ' ').split(/\s+/).filter((word) => /\w/.test(word)).length;
  label.textContent = `${cjk + latin} 字`;
}

async function openEditor(kind, slug) {
  try {
    const content = slug ? await api(`/api/content?kind=${kind}&slug=${encodeURIComponent(slug)}`) : null;
    S.editor = content
      ? {
          kind,
          isNew: false,
          originalSlug: content.slug,
          slug: content.slug,
          data: content.data,
          body: content.body,
        }
      : newEditor(kind);
    render();
    window.scrollTo({ top: 0 });
  } catch (error) {
    toast(error.message, 'error');
  }
}

function newEditor(kind) {
  const date = today();
  return {
    kind,
    isNew: true,
    originalSlug: '',
    slug: kind === 'note' ? `${date}-untitled` : '',
    data:
      kind === 'post'
        ? { title: '', description: '', pubDate: date, tags: [], draft: false }
        : { date, kind: '一段话', title: '', tags: [], draft: false },
    body: '',
  };
}

async function saveEditor({ build = false } = {}) {
  const editor = S.editor;
  const form = $('#ed-form');
  if (!form) return;

  const values = Object.fromEntries(new FormData(form).entries());
  const isPost = editor.kind === 'post';
  const slug = String(values.slug ?? '').trim();

  if (!editor.isNew && slug !== editor.originalSlug) {
    const ok = window.confirm(
      `改文件名会改变网址：\n\n${editor.originalSlug} → ${slug}\n\n旧链接会 404，确定继续？`,
    );
    if (!ok) return;
  }

  const draft = form.querySelector('[name="draft"]').checked;
  const payload = {
    kind: editor.kind,
    slug,
    originalSlug: editor.isNew ? '' : editor.originalSlug,
    body: values.body,
    data: isPost
      ? {
          title: values.title,
          description: values.description,
          pubDate: values.pubDate,
          updatedDate: values.updatedDate,
          tags: values.tags,
          draft,
        }
      : {
          date: values.date,
          kind: values.kind,
          title: values.title,
          tags: values.tags,
          draft,
        },
  };

  const hint = $('#ed-hint');
  try {
    hint.textContent = '保存中…';
    const result = await api('/api/content/save', payload);
    S.state = await api('/api/state');
    S.editor = null;
    S.view = editor.kind === 'post' ? 'posts' : 'notes';
    render();
    toast(`已保存：${result.slug}`);
    if (result.warnings?.length) toast(result.warnings.join('；'), 'warn');

    if (build) {
      const built = await runBuild();
      if (built.ok) {
        const href = S.state.previewUrl + result.url;
        openModal({
          title: '构建完成',
          body: `<p>预览地址：<a href="${esc(href)}" target="_blank" rel="noreferrer">${esc(href)}</a></p>
            <p class="muted small">草稿不会进构建产物；草稿要看效果请跑 <code>npm run dev</code>。</p>`,
          actions: [{ label: '关闭', action: 'close-modal' }],
        });
      }
    }
  } catch (error) {
    if (hint) hint.textContent = '';
    toast(error.message, 'error');
  }
}

/* ---------------------------------------------------------------- 动作 */

async function runBuild() {
  toast('构建中…', 'progress');
  try {
    const result = await api('/api/build', {});
    showConsole(
      result.ok ? `构建通过 · ${result.durationMs} ms` : `构建失败 · ${result.durationMs} ms`,
      result.output,
    );
    S.state = await api('/api/state');
    render();
    toast(result.ok ? '构建通过，可以预览了' : '构建失败，看下面的输出', result.ok ? 'ok' : 'error');
    return result;
  } catch (error) {
    showConsole('构建失败', error.message);
    toast(error.message, 'error');
    return { ok: false };
  }
}

async function publishOpen() {
  const repo = S.state.repo;
  if (!repo.changes.length) {
    toast('没有改动需要发布', 'warn');
    return;
  }
  const message = `内容更新（${repo.changes.length} 个文件）`;
  openModal({
    title: '发布',
    body: `
      <p class="muted small">执行 <code>git add -A</code> → <code>commit</code> → <code>push</code>，约 1 分钟后线上生效。</p>
      <label>提交信息<input id="commit-msg" value="${esc(message)}" /></label>
      <label class="check"><input type="checkbox" id="push-now" checked /> 推送到 GitHub（不勾只提交到本地）</label>
      <p class="muted small">.gitignore 已经排除了 node_modules、dist、回收站和本地 agent 目录。</p>`,
    actions: [
      { label: '取消', action: 'close-modal' },
      { label: '提交并发布', action: 'do-publish', class: 'primary' },
    ],
  });
  setTimeout(() => $('#commit-msg')?.select(), 0);
}

async function doPublish() {
  const message = $('#commit-msg').value.trim();
  const push = $('#push-now').checked;
  closeModal();
  toast('提交中…', 'progress');
  try {
    const result = await api('/api/publish', { message, push });
    showConsole(
      result.ok ? '发布完成' : '发布失败',
      result.hint ? `${result.output}\n\n提示：${result.hint}` : result.output,
    );
    S.state = await api('/api/state');
    render();
    if (result.nothingToCommit) toast('没有需要提交的改动');
    else if (result.ok) toast(push ? '已推送，等 Actions 构建' : '已提交到本地');
    else toast(result.hint || '发布失败，看下面的输出', 'error');
  } catch (error) {
    showConsole('发布失败', error.message);
    toast(error.message, 'error');
  }
}

function askDelete(kind, slug) {
  S.pendingDelete = { kind, slug };
  openModal({
    title: '删除',
    body: `<p>${kind === 'post' ? '文章' : '想法'} <code>${esc(slug)}</code> 会被移到回收站，可以还原。</p>
      <p class="muted small">删除前想一想：有没有别的文章还链到它？体检里能查出来。</p>`,
    actions: [
      { label: '取消', action: 'close-modal' },
      { label: '移到回收站', action: 'do-delete', class: 'danger' },
    ],
  });
}

async function doDelete() {
  const pending = S.pendingDelete;
  closeModal();
  if (!pending) return;
  try {
    await api('/api/content/delete', pending);
    S.check = null;
    await refresh({ toastMessage: '已移到回收站' });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function doRestore(id) {
  try {
    const result = await api('/api/content/restore', { id });
    await refresh({ toastMessage: `已还原：${result.slug}` });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function doCheck() {
  toast('体检中…', 'progress');
  try {
    S.check = await api('/api/check');
    render();
    const { counts } = S.check;
    toast(counts.error ? `${counts.error} 个错误` : '体检完成', counts.error ? 'error' : 'ok');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function doDiff() {
  try {
    const result = await api('/api/diff');
    openModal({
      title: '工作区改动',
      body: `<pre class="diff">${esc(result.text)}</pre>`,
      actions: [{ label: '关闭', action: 'close-modal' }],
    });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function doLive() {
  toast('检查线上…', 'progress');
  try {
    const live = await api('/api/live');
    S.state.live = live;
    renderChips();
    render();
    toast(live.ok ? `线上是 ${shortCommit(live.commit)}` : '连不上线上，稍后再试', live.ok ? 'ok' : 'warn');
  } catch (error) {
    toast(error.message, 'error');
  }
}

/* ---------------------------------------------------------------- 事件 */

document.addEventListener('click', async (event) => {
  const trigger = event.target.closest('[data-action]');
  if (!trigger) return;
  const action = trigger.dataset.action;

  if (action === 'close-modal') return closeModal();
  if (action === 'theme') return toggleTheme();
  if (action === 'refresh') return refresh({ toastMessage: '数据已刷新' });
  if (action === 'build') return runBuild();
  if (action === 'publish') return publishOpen();
  if (action === 'do-publish') return doPublish();
  if (action === 'diff') return doDiff();
  if (action === 'check') return doCheck();
  if (action === 'live') return doLive();
  if (action === 'close-console') {
    $('#console').hidden = true;
    return undefined;
  }
  if (action === 'new') return openEditor(trigger.dataset.kind, null);
  if (action === 'edit') return openEditor(trigger.dataset.kind, trigger.dataset.slug);
  if (action === 'delete') return askDelete(trigger.dataset.kind, trigger.dataset.slug);
  if (action === 'do-delete') return doDelete();
  if (action === 'restore') return doRestore(trigger.dataset.id);
  if (action === 'cancel') {
    S.editor = null;
    render();
    return undefined;
  }
  if (action === 'save') return saveEditor({});
  if (action === 'save-build') return saveEditor({ build: true });
  if (action === 'delete-current') return askDelete(S.editor.kind, S.editor.originalSlug);
  if (action === 'project-add') {
    S.projects = collectProjects();
    S.projects.push({ name: '', summary: '', stack: [], status: '进行中' });
    return render();
  }
  if (action === 'project-remove') {
    S.projects = collectProjects();
    S.projects.splice(Number(trigger.dataset.index), 1);
    return render();
  }
  if (action === 'project-save') {
    try {
      S.projects = collectProjects();
      await api('/api/projects/save', { projects: S.projects });
      await refresh({ toastMessage: '项目已保存' });
    } catch (error) {
      toast(error.message, 'error');
    }
    return undefined;
  }

  return undefined;
});

document.addEventListener('click', (event) => {
  const navButton = event.target.closest('[data-view]');
  if (!navButton) return;
  S.view = navButton.dataset.view;
  S.editor = null;
  render();
});

document.addEventListener('submit', (event) => {
  if (event.target.id !== 'ed-form') return;
  event.preventDefault();
  saveEditor({});
});

document.addEventListener('input', (event) => {
  if (event.target.matches('#ed-form textarea[name="body"]')) updateWordCount();
});

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    if (S.editor) {
      event.preventDefault();
      saveEditor({});
    }
  }
  if (event.key === 'Escape') {
    if (!$('#modal').hidden) closeModal();
  }
});

$('#overlay').addEventListener('click', closeModal);

/* ---------------------------------------------------------------- 主题 */

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('studio-theme', theme);
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
}

const savedTheme = localStorage.getItem('studio-theme');
if (savedTheme === 'dark' || savedTheme === 'light') applyTheme(savedTheme);

/* ---------------------------------------------------------------- 启动 */

(async () => {
  try {
    S.state = await api('/api/state');
    render();
  } catch (error) {
    $('#main').innerHTML = `<section class="card"><h1>连不上工作台</h1><p class="muted">${esc(error.message)}</p></section>`;
  }
})();

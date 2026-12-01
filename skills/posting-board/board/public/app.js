const $ = (id) => document.getElementById(id);
const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};
const store = {
  get: (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} }
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const PF = { tiktok: 'TT', instagram: 'IG', youtube: 'YT', threads: 'TH', facebook: 'FB', x: 'X' };
const dateTime = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

const params = new URLSearchParams(location.search);
if (params.get('k')) store.set('pb-key', params.get('k'));
const key = params.get('k') || store.get('pb-key');
let account = params.has('a') ? params.get('a') : store.get('pb-account');
let tab = 'todo';
let data = { accounts: [], posts: [] };
let loadedAt = 0;
let openId = null;
let pushedHash = false;
const saves = new Map();
let toastTimer;

function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}

function showMsg(text) {
  $('msg').textContent = text;
  $('msg').hidden = !text;
}

function api(path, options = {}) {
  return fetch(path, { cache: 'no-store', ...options, headers: { 'x-board-key': key, ...(options.headers || {}) } });
}

// Превью через оптимизатор картинок Vercel; если он недоступен, грузим оригинал.
function image(url, width, className) {
  const img = make('img', className);
  img.loading = 'lazy';
  img.decoding = 'async';
  img.alt = '';
  const local = /^(localhost|127\.)/.test(location.hostname);
  img.src = local ? url : `/_vercel/image?url=${encodeURIComponent(url)}&w=${width}&q=75`;
  img.addEventListener('error', () => { if (img.src !== url) img.src = url; }, { once: true });
  return img;
}

function mediaPreview(media, width, className) {
  if (media?.contentType?.startsWith('video/')) {
    const video = make('video', className);
    video.src = `${media.url}#t=0.1`;
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    return video;
  }
  return media ? image(media.url, width, className) : make('div', className);
}

const accountOf = (post) => data.accounts.find((a) => a.key === post.accountKey) || { platform: post.platform, handle: post.handle };
const accountLabel = (a) => `${PF[a.platform] || a.platform || ''} @${a.handle || '?'}`;
const shortDate = (iso) => iso ? dateTime.format(new Date(iso)).replace(',', ' в') : '';
const plannedLabel = (day) => day ? `на ${day.slice(8, 10)}.${day.slice(5, 7)}` : '';
const filesLabel = (post) => {
  if (post.type === 'video') return 'видео';
  return `${post.media.length} фото`;
};

function visiblePosts(status) {
  return data.posts
    .filter((post) => post.status === status && (!account || post.accountKey === account))
    .sort(status === 'todo'
      ? (a, b) => (a.plannedFor || '9').localeCompare(b.plannedFor || '9') || a.id.localeCompare(b.id, undefined, { numeric: true })
      : (a, b) => (b.publishedAt || '').localeCompare(a.publishedAt || ''));
}

function setAccount(value) {
  account = value;
  store.set('pb-account', value);
  const next = new URLSearchParams(location.search);
  if (value) next.set('a', value); else next.delete('a');
  history.replaceState(history.state, '', `${location.pathname}?${next}${location.hash}`);
  render();
}

function renderChips() {
  const chips = $('chips');
  chips.replaceChildren();
  const todoCount = (k) => data.posts.filter((p) => p.status === 'todo' && (!k || p.accountKey === k)).length;
  const all = make('button', `chip${account ? '' : ' on'}`);
  all.type = 'button';
  all.append('Все ', make('small', '', String(todoCount(''))));
  all.addEventListener('click', () => setAccount(''));
  chips.append(all);
  if (account && !data.accounts.some((a) => a.key === account)) account = '';
  for (const a of data.accounts) {
    const chip = make('button', `chip${a.key === account ? ' on' : ''}`);
    chip.type = 'button';
    chip.append(make('span', 'pf', PF[a.platform] || a.platform), `@${a.handle} `, make('small', '', String(todoCount(a.key))));
    chip.addEventListener('click', () => setAccount(a.key));
    chips.append(chip);
  }
  chips.querySelector('.chip.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

function card(post) {
  const el = make('button', 'card');
  el.type = 'button';
  el.append(mediaPreview(post.media[0], 256, 'cover'));
  const text = make('div');
  const top = make('div', 'card-top');
  top.append(make('span', 'num', `#${post.id}`), make('span', '', accountLabel(accountOf(post))));
  if (post.product) top.append(make('span', '', `· ${post.product}`));
  text.append(top, make('div', 'hook', post.hook || post.title));
  if (post.status === 'published') {
    text.append(make('div', 'meta ok', `Опубликовано ${shortDate(post.publishedAt)}${post.postUrl ? '' : ' · без ссылки'}`));
  } else {
    text.append(make('div', 'meta', [filesLabel(post), plannedLabel(post.plannedFor)].filter(Boolean).join(' · ')));
  }
  el.append(text);
  el.addEventListener('click', () => { pushedHash = true; location.hash = post.id; });
  return el;
}

function render() {
  renderChips();
  const list = $('list');
  list.replaceChildren();
  const todo = visiblePosts('todo');
  const published = visiblePosts('published');
  $('n-todo').textContent = todo.length;
  $('n-published').textContent = published.length;
  for (const button of document.querySelectorAll('.seg button')) {
    const on = button.dataset.tab === tab;
    button.classList.toggle('on', on);
    button.setAttribute('aria-selected', String(on));
  }
  const posts = tab === 'todo' ? todo : published;
  if (!posts.length) {
    list.append(make('div', 'empty', tab === 'todo'
      ? (data.posts.length ? 'Здесь пусто: всё выложено. Новые задачи появятся, когда агент отправит контент.' : 'Задач пока нет. Скажи агенту «отправляй на выкладку на аккаунт …», и они появятся здесь.')
      : 'Опубликованные посты появятся здесь.'));
  }
  for (const post of posts) list.append(card(post));
}

async function load() {
  $('refresh').classList.add('spin');
  try {
    const response = await api('/api/board');
    const json = await response.json().catch(() => ({}));
    if (response.status === 401) { showMsg('Открой доску по полной ссылке: в ней есть ключ доступа.'); return; }
    if (!response.ok) throw new Error(json.error || 'База недоступна.');
    data = json;
    loadedAt = Date.now();
    showMsg('');
    render();
    if (openId) {
      if (data.posts.some((p) => p.id === openId)) renderSheet(); else closeSheet();
    } else if (location.hash.length > 1) openFromHash();
  } catch (error) {
    showMsg(`${error.message || 'Нет связи.'} Потяни «обновить» через минуту.`);
  } finally {
    $('refresh').classList.remove('spin');
  }
}

// ---------- задача ----------

const current = () => data.posts.find((p) => p.id === openId);

function prepare(post) {
  let state = saves.get(post.id);
  if (state && !state.error) return state;
  state = { done: 0, total: post.media.length, files: null, error: '' };
  saves.set(post.id, state);
  const files = new Array(post.media.length);
  let next = 0;
  const worker = async () => {
    while (next < post.media.length) {
      const i = next++;
      const m = post.media[i];
      const response = await fetch(m.url);
      if (!response.ok) throw new Error(`Файл ${i + 1} не скачался.`);
      const blob = await response.blob();
      files[i] = new File([blob], `${post.id}-${m.name}`, { type: m.contentType || blob.type });
      state.done += 1;
      if (openId === post.id) updateSave(post);
    }
  };
  Promise.all([worker(), worker(), worker()])
    .then(() => { state.files = files; })
    .catch((error) => { state.error = error.message || 'Не скачалось.'; })
    .finally(() => { if (openId === post.id) updateSave(post); });
  return state;
}

function updateSave(post) {
  const state = saves.get(post.id);
  const button = $('save');
  const video = post.type === 'video';
  const what = video ? (post.media.length > 1 ? `${post.media.length} видео` : 'видео') : `${post.media.length} фото`;
  button.disabled = !state?.files && !state?.error;
  if (state?.error) {
    button.textContent = 'Повторить загрузку';
    $('save-hint').textContent = `${state.error} Проверь интернет и нажми ещё раз.`;
  } else if (!state?.files) {
    button.textContent = `Готовим ${state ? state.done : 0} из ${post.media.length}…`;
    $('save-hint').textContent = 'Файлы подгружаются, это пара секунд.';
  } else {
    button.textContent = `Сохранить ${what}`;
    $('save-hint').textContent = isTouch()
      ? 'Откроется меню телефона: выбери «Сохранить изображения». Фото лягут в галерею по порядку.'
      : 'Файлы скачаются в папку загрузок.';
  }
}

async function saveAll() {
  const post = current();
  if (!post) return;
  const state = saves.get(post.id);
  if (state?.error) { saves.delete(post.id); prepare(post); updateSave(post); return; }
  if (!state?.files) return;
  const files = state.files;
  if (isTouch() && navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files });
      toast('Готово. Слайды в галерее');
    } catch (error) {
      if (error.name !== 'AbortError') $('save-hint').textContent = 'Меню не открылось. Сохрани слайды долгим нажатием на картинку.';
    }
    return;
  }
  for (const file of files) {
    const url = URL.createObjectURL(file);
    const a = make('a');
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    await sleep(300);
  }
  toast(`Скачано файлов: ${files.length}`);
}

async function copyCaption() {
  const post = current();
  if (!post) return;
  try {
    await navigator.clipboard.writeText(post.caption);
  } catch {
    const field = make('textarea');
    field.value = post.caption;
    field.style.cssText = 'position:fixed;opacity:0;top:0';
    document.body.append(field);
    field.select();
    const ok = document.execCommand('copy');
    field.remove();
    if (!ok) { toast('Не скопировалось: выдели текст вручную'); return; }
  }
  toast('Описание скопировано');
}

async function changeStatus(post, status, postUrl, button) {
  const label = button?.textContent;
  if (button) { button.disabled = true; button.textContent = 'Сохраняем…'; }
  try {
    const response = await api('/api/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: post.id, status, postUrl })
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || 'Не сохранилось.');
    const index = data.posts.findIndex((p) => p.id === post.id);
    if (index >= 0) data.posts[index] = json.post;
    render();
    renderSheet();
    toast(status === 'published' ? (postUrl ? 'Ссылка сохранена' : 'Отмечено: опубликовано') : 'Вернули в «К выкладке»');
  } catch (error) {
    toast(error.message);
    if (button) { button.disabled = false; button.textContent = label; }
  }
}

function nextTodo(post) {
  const todo = visiblePosts('todo').filter((p) => p.accountKey === post.accountKey || !account);
  return todo.find((p) => p.id !== post.id) || null;
}

function renderPublish(post) {
  const box = $('publish');
  box.replaceChildren();
  if (post.status !== 'published') {
    const button = make('button', 'btn ok', '✓ Опубликовано');
    button.type = 'button';
    button.addEventListener('click', () => changeStatus(post, 'published', undefined, button));
    box.append(button, make('p', 'hint', 'Нажми, когда пост вышел. Ссылку на пост можно добавить сразу после этого или позже.'));
    return;
  }
  box.append(make('div', 'done', `✓ Опубликовано ${shortDate(post.publishedAt)}`));
  const row = make('form', 'link-row');
  const input = make('input');
  input.type = 'url';
  input.inputMode = 'url';
  input.placeholder = 'Ссылка на пост';
  input.value = post.postUrl || '';
  input.autocomplete = 'off';
  const save = make('button', 'btn', post.postUrl ? 'Обновить' : 'Сохранить');
  save.type = 'submit';
  row.append(input, save);
  row.addEventListener('submit', (event) => {
    event.preventDefault();
    changeStatus(post, 'published', input.value.trim(), save);
  });
  box.append(row);
  if (post.postUrl) {
    const link = make('a', 'btn', 'Открыть пост');
    link.href = post.postUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    box.append(link);
  } else {
    box.append(make('p', 'hint', 'Ссылка нужна, чтобы потом подтянуть просмотры в аналитику.'));
  }
  const next = nextTodo(post);
  if (next) {
    const go = make('button', 'btn primary', `Следующая: #${next.id} →`);
    go.type = 'button';
    go.addEventListener('click', () => { history.replaceState(history.state, '', `#${next.id}`); openFromHash(); });
    box.append(go);
  }
  const undo = make('button', 'text-btn', 'Вернуть в «К выкладке»');
  undo.type = 'button';
  undo.addEventListener('click', () => changeStatus(post, 'todo', undefined, undo));
  box.append(undo);
}

function renderSheet() {
  const post = current();
  if (!post) return;
  const acc = accountOf(post);
  $('sheet-title').textContent = `#${post.id}`;
  const accLink = $('sheet-account');
  accLink.replaceChildren(make('span', 'pf', PF[acc.platform] || acc.platform || ''), `@${acc.handle}`);
  accLink.href = acc.url || '#';
  $('sheet-hook').textContent = post.hook || post.title;
  const slides = $('slides');
  if (slides.dataset.post !== post.id) {
    slides.dataset.post = post.id;
    slides.replaceChildren(...post.media.map((m, i) => {
      const slide = make('div', 'slide');
      const preview = mediaPreview(m, 640);
      if (preview.tagName === 'VIDEO') { preview.controls = true; preview.muted = false; }
      slide.append(preview, make('span', '', `${i + 1}/${post.media.length}`));
      return slide;
    }));
    slides.scrollLeft = 0;
  }
  $('caption').textContent = post.caption;
  $('sound').textContent = post.sound || '';
  $('sound-block').hidden = !post.sound;
  $('notes').textContent = post.notes || '';
  $('notes-block').hidden = !post.notes;
  const ref = post.reference?.url;
  $('ref-block').hidden = !ref;
  if (ref) {
    const views = post.reference.views ? ` · ${Number(post.reference.views).toLocaleString('ru-RU')} просмотров` : '';
    $('ref').href = ref;
    $('ref').textContent = `Оригинал${views}`;
  }
  updateSave(post);
  renderPublish(post);
}

function openFromHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (!id) { closeSheet(); return; }
  const post = data.posts.find((p) => p.id === id);
  if (!post) { if (loadedAt) closeSheet(); return; }
  openId = id;
  $('sheet').hidden = false;
  document.body.style.overflow = 'hidden';
  renderSheet();
  $('sheet').querySelector('.sheet-panel').scrollTop = 0;
  prepare(post);
  updateSave(post);
}

function closeSheet() {
  openId = null;
  $('sheet').hidden = true;
  document.body.style.overflow = '';
}

function goBack() {
  if (pushedHash) { pushedHash = false; history.back(); return; }
  history.replaceState(history.state, '', `${location.pathname}${location.search}`);
  closeSheet();
}

$('back').addEventListener('click', goBack);
$('sheet').addEventListener('click', (event) => { if (event.target === $('sheet')) goBack(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && openId) goBack(); });
window.addEventListener('hashchange', openFromHash);
$('save').addEventListener('click', saveAll);
$('copy').addEventListener('click', copyCaption);
$('refresh').addEventListener('click', load);
for (const button of document.querySelectorAll('.seg button')) {
  button.addEventListener('click', () => { tab = button.dataset.tab; render(); });
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - loadedAt > 15000) load();
});

load();

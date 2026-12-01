#!/usr/bin/env node
// Командная строка доски выкладки. Запуск: node scripts/board.mjs <команда>
import { readFile, writeFile, mkdir, readdir, mkdtemp, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(root, '.env.local'));

const { put } = await import('@vercel/blob');
const {
  PLATFORMS, accountKey, parseAccount, readDb, resolveAccount, setStatus, updateDb
} = await import('../lib/db.js');

const MEDIA_TYPES = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime'
};
const BOOLEAN_FLAGS = new Set(['dry-run', 'allow-duplicate', 'keep-png', 'json', 'all']);

function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (!match || process.env[match[1]] !== undefined) continue;
    process.env[match[1]] = match[2].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
}

function parseArgs(list) {
  const args = [];
  const flags = {};
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item.startsWith('--')) { args.push(item); continue; }
    const name = item.slice(2);
    if (BOOLEAN_FLAGS.has(name)) flags[name] = true;
    else flags[name] = list[++i];
  }
  return { args, flags };
}

function fail(message) {
  console.error(`Ошибка: ${message}`);
  process.exit(1);
}

function boardLink({ account, post } = {}) {
  const base = (process.env.BOARD_URL || '').replace(/\/$/, '');
  if (!base) return '(BOARD_URL не задан)';
  const params = new URLSearchParams();
  if (process.env.BOARD_KEY) params.set('k', process.env.BOARD_KEY);
  if (account) params.set('a', account);
  const query = params.toString();
  return `${base}/${query ? `?${query}` : ''}${post ? `#${post}` : ''}`;
}

const naturalSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const normalizeCaption = (text) => String(text || '').toLowerCase().replace(/\s+/g, ' ').trim();
const hasSips = (() => { try { execFileSync('which', ['sips'], { stdio: 'ignore' }); return true; } catch { return false; } })();

async function collectFiles(item, base) {
  let files = [];
  if (Array.isArray(item.files)) files = item.files.map((file) => path.resolve(base, file));
  else if (item.dir) {
    const dir = path.resolve(base, item.dir);
    const names = (await readdir(dir)).filter((name) => MEDIA_TYPES[path.extname(name).toLowerCase()]).sort(naturalSort);
    files = names.map((name) => path.join(dir, name));
  }
  for (const file of files) {
    if (!existsSync(file)) fail(`файл не найден: ${file}`);
    if (!MEDIA_TYPES[path.extname(file).toLowerCase()]) fail(`формат не подходит (нужны jpg, png, webp, mp4, mov): ${file}`);
  }
  return files;
}

// PNG весит в 5–8 раз больше JPEG того же качества: на телефон быстрее грузится JPEG.
function toJpeg(file, tmpDir, keepPng) {
  if (keepPng || !hasSips || path.extname(file).toLowerCase() !== '.png') return file;
  const out = path.join(tmpDir, `${randomUUID()}.jpg`);
  execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', file, '--out', out], { stdio: 'ignore' });
  return out;
}

async function uploadFiles(files, keepPng) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'posting-board-'));
  const folder = `media/${randomUUID()}`;
  try {
    const uploads = files.map((source, index) => async () => {
      const file = toJpeg(source, tmpDir, keepPng);
      const ext = path.extname(file).toLowerCase().replace('.jpeg', '.jpg');
      const name = `${String(index + 1).padStart(2, '0')}${ext}`;
      const body = await readFile(file);
      const blob = await put(`${folder}/${name}`, body, {
        access: 'public', contentType: MEDIA_TYPES[ext], addRandomSuffix: false, cacheControlMaxAge: 31536000
      });
      return { url: blob.url, name, contentType: MEDIA_TYPES[ext], size: body.length, source };
    });
    const results = [];
    for (let i = 0; i < uploads.length; i += 4) {
      results.push(...await Promise.all(uploads.slice(i, i + 4).map((run) => run())));
    }
    return results;
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function send([manifestPath], flags) {
  if (!manifestPath) fail('укажи файл задания: node scripts/board.mjs send post.json');
  const manifestFile = path.resolve(manifestPath);
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'));
  const base = path.dirname(manifestFile);
  const items = Array.isArray(manifest.posts) ? manifest.posts : [manifest];
  const { db: current } = await readDb();

  const seen = new Map(Object.values(current.posts)
    .filter((post) => post.status !== 'cancelled')
    .map((post) => [normalizeCaption(post.caption), post.id]));
  const prepared = [];
  for (const [index, item] of items.entries()) {
    const label = `пост ${index + 1}`;
    const accountInput = item.account || manifest.account;
    if (!accountInput) fail(`${label}: не указан аккаунт`);
    const resolved = resolveAccount(current, accountInput);
    if (resolved.error) {
      fail(`${resolved.error}\nНовый аккаунт: node scripts/board.mjs add-account ${resolved.platform || 'tiktok'} @${resolved.handle} --product "<продукт>"`);
    }
    const caption = String(item.caption || '').trim();
    if (!caption) fail(`${label}: пустое описание (caption)`);
    const key = normalizeCaption(caption);
    if (seen.has(key) && !flags['allow-duplicate']) {
      fail(`${label}: такое описание уже есть у #${seen.get(key)}. Описания должны быть уникальными, по ним пост находится в аналитике.`);
    }
    seen.set(key, `в этом задании, ${label}`);
    const files = await collectFiles(item, base);
    if (!files.length) fail(`${label}: нет файлов (files или dir)`);
    prepared.push({ item, account: resolved.account, caption, files });
  }

  if (flags['dry-run']) {
    for (const p of prepared) console.log(`ок: ${p.account.platform}:@${p.account.handle} · ${p.files.length} файл(ов) · ${p.item.hook || p.caption.split('\n')[0]}`);
    return;
  }

  for (const p of prepared) {
    process.stdout.write(`Загружаю ${p.files.length} файл(ов) для @${p.account.handle}… `);
    p.media = await uploadFiles(p.files, flags['keep-png']);
    console.log('готово');
  }

  const created = await updateDb((db) => prepared.map(({ item, account, caption, media, files }) => {
    const id = String(db.nextId).padStart(3, '0');
    db.nextId += 1;
    const now = new Date().toISOString();
    const images = media.every((m) => m.contentType.startsWith('image/'));
    db.posts[id] = {
      id,
      accountKey: account.key,
      type: item.type || (images ? (media.length > 1 ? 'carousel' : 'photo') : 'video'),
      title: item.title || item.hook || caption.split('\n')[0].slice(0, 90),
      hook: item.hook || '',
      caption,
      sound: item.sound || manifest.sound || '',
      notes: item.notes || manifest.notes || '',
      product: item.product || manifest.product || account.product || '',
      formula: item.formula || manifest.formula || '',
      batch: item.batch || manifest.batch || '',
      reference: item.reference || manifest.reference || null,
      plannedFor: item.plannedFor || manifest.plannedFor || '',
      media,
      createdAt: now,
      createdBy: flags.by || manifest.by || '',
      sourceDir: path.dirname(files[0]),
      status: 'todo',
      statusAt: now,
      publishedAt: '',
      postUrl: ''
    };
    db.events.push({ postId: id, status: 'todo', at: now, postUrl: '' });
    return db.posts[id];
  }));

  console.log(`\nНа доске ${created.length} нов(ых) задач(и):`);
  for (const post of created) console.log(`  #${post.id} · ${post.accountKey} · ${post.media.length} файл(ов) · ${post.title}`);
  const accounts = [...new Set(created.map((post) => post.accountKey))];
  console.log(`\nДоска: ${boardLink({ account: accounts.length === 1 ? accounts[0] : '' })}`);
}

async function addAccount([first, second], flags) {
  const parsed = parseAccount(second ? `${first}:${second}` : first);
  if (!PLATFORMS[parsed.platform]) fail(`платформа: ${Object.keys(PLATFORMS).join(', ')}. Пример: add-account tiktok @handle`);
  if (!/^[a-z0-9._-]{2,60}$/.test(parsed.handle)) fail(`странный ник: ${parsed.handle}`);
  const key = accountKey(parsed.platform, parsed.handle);
  const account = await updateDb((db) => {
    const existing = db.accounts[key];
    db.accounts[key] = {
      key,
      platform: parsed.platform,
      handle: parsed.handle,
      product: flags.product ?? existing?.product ?? '',
      name: flags.name ?? existing?.name ?? '',
      createdAt: existing?.createdAt || new Date().toISOString()
    };
    return db.accounts[key];
  });
  console.log(`Аккаунт ${account.platform}:@${account.handle}${account.product ? ` (${account.product})` : ''} на доске.`);
  console.log(`Ссылка для телефона: ${boardLink({ account: key })}`);
}

async function removeAccount([handle]) {
  if (!handle) fail('пример: remove-account @handle');
  const removed = await updateDb((db) => {
    const resolved = resolveAccount(db, handle);
    if (resolved.error) fail(resolved.error);
    const key = resolved.account.key;
    const active = Object.values(db.posts).filter((post) => post.accountKey === key && post.status !== 'cancelled');
    if (active.length) fail(`у аккаунта есть задачи: ${active.map((post) => `#${post.id}`).join(', ')}. Сначала сними их: cancel ${active.map((post) => post.id).join(' ')}`);
    delete db.accounts[key];
    return key;
  });
  console.log(`Аккаунт ${removed} убран с доски. История его задач осталась в базе.`);
}

function counts(db, key) {
  const posts = Object.values(db.posts).filter((post) => post.accountKey === key);
  return {
    todo: posts.filter((post) => post.status === 'todo').length,
    published: posts.filter((post) => post.status === 'published').length
  };
}

async function accounts() {
  const { db } = await readDb();
  const list = Object.values(db.accounts);
  if (!list.length) { console.log('Аккаунтов пока нет. Добавь: node scripts/board.mjs add-account tiktok @handle --product "Продукт"'); return; }
  for (const account of list) {
    const c = counts(db, account.key);
    console.log(`${account.platform}:@${account.handle}\t${account.product || '—'}\tк выкладке ${c.todo}, опубликовано ${c.published}\t${boardLink({ account: account.key })}`);
  }
}

async function listPosts(_, flags) {
  const { db } = await readDb();
  let posts = Object.values(db.posts);
  if (!flags.all) posts = posts.filter((post) => post.status !== 'cancelled');
  if (flags.status) posts = posts.filter((post) => post.status === flags.status);
  if (flags.account) {
    const resolved = resolveAccount(db, flags.account);
    if (resolved.error) fail(resolved.error);
    posts = posts.filter((post) => post.accountKey === resolved.account.key);
  }
  if (flags.json) { console.log(JSON.stringify(posts, null, 2)); return; }
  for (const post of posts) {
    console.log(`#${post.id}\t${post.status}\t${post.accountKey}\t${post.media.length} ф.\t${post.title}${post.postUrl ? `\t${post.postUrl}` : ''}`);
  }
}

async function changeStatus([id, status], flags) {
  if (!id || !['todo', 'published', 'cancelled'].includes(status)) fail('пример: status 012 published --url https://...');
  const post = await updateDb((db) => setStatus(db, String(id).padStart(3, '0'), status, flags.url));
  console.log(`#${post.id} → ${post.status}${post.postUrl ? ` (${post.postUrl})` : ''}`);
}

async function cancel(ids) {
  if (!ids.length) fail('пример: cancel 012 013');
  await updateDb((db) => ids.forEach((id) => setStatus(db, String(id).padStart(3, '0'), 'cancelled')));
  console.log(`Сняты с доски: ${ids.join(', ')}`);
}

function csv(rows) {
  const cell = (value) => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return rows.map((row) => row.map(cell).join(',')).join('\n') + '\n';
}

async function openSqlite(flags) {
  process.removeAllListeners('warning');
  const { DatabaseSync } = await import('node:sqlite');
  const outDir = path.resolve(flags.out || path.join(root, 'data'));
  await mkdir(outDir, { recursive: true });
  return { sql: new DatabaseSync(path.join(outDir, 'board.sqlite')), outDir };
}

const POST_COLUMNS = ['id', 'account_key', 'platform', 'handle', 'type', 'product', 'formula', 'batch', 'title', 'hook', 'caption', 'sound', 'notes',
  'reference_url', 'reference_views', 'reference_saves', 'planned_for', 'media_count', 'created_at', 'created_by', 'source_dir',
  'status', 'status_at', 'published_at', 'post_url'];

async function exportDb(_, flags) {
  const { db } = await readDb();
  const { sql, outDir } = await openSqlite(flags);
  sql.exec(`
    DROP TABLE IF EXISTS accounts; DROP TABLE IF EXISTS posts; DROP TABLE IF EXISTS media; DROP TABLE IF EXISTS events;
    CREATE TABLE accounts (key TEXT PRIMARY KEY, platform TEXT, handle TEXT, product TEXT, name TEXT, url TEXT, created_at TEXT);
    CREATE TABLE posts (${POST_COLUMNS.map((c) => `${c} ${['reference_views', 'reference_saves', 'media_count'].includes(c) ? 'INTEGER' : 'TEXT'}${c === 'id' ? ' PRIMARY KEY' : ''}`).join(', ')});
    CREATE TABLE media (post_id TEXT, position INTEGER, url TEXT, content_type TEXT, bytes INTEGER, source TEXT);
    CREATE TABLE events (post_id TEXT, status TEXT, at TEXT, post_url TEXT);
    CREATE TABLE IF NOT EXISTS metrics (post_id TEXT, fetched_at TEXT, views INTEGER, likes INTEGER, comments INTEGER, shares INTEGER, saves INTEGER);
  `);
  const insertAccount = sql.prepare('INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insertPost = sql.prepare(`INSERT INTO posts VALUES (${POST_COLUMNS.map(() => '?').join(', ')})`);
  const insertMedia = sql.prepare('INSERT INTO media VALUES (?, ?, ?, ?, ?, ?)');
  const insertEvent = sql.prepare('INSERT INTO events VALUES (?, ?, ?, ?)');
  const rows = [];
  sql.exec('BEGIN');
  for (const a of Object.values(db.accounts)) {
    insertAccount.run(a.key, a.platform, a.handle, a.product || '', a.name || '', PLATFORMS[a.platform]?.profile(a.handle) || '', a.createdAt || '');
  }
  for (const p of Object.values(db.posts)) {
    const a = db.accounts[p.accountKey] || {};
    const row = [p.id, p.accountKey, a.platform || '', a.handle || '', p.type, p.product || '', p.formula || '', p.batch || '', p.title || '', p.hook || '',
      p.caption || '', p.sound || '', p.notes || '', p.reference?.url || '', p.reference?.views ?? null, p.reference?.saves ?? null, p.plannedFor || '',
      p.media.length, p.createdAt || '', p.createdBy || '', p.sourceDir || '', p.status, p.statusAt || '', p.publishedAt || '', p.postUrl || ''];
    insertPost.run(...row);
    rows.push(row);
    p.media.forEach((m, i) => insertMedia.run(p.id, i + 1, m.url, m.contentType, m.size || null, m.source || ''));
  }
  for (const e of db.events) insertEvent.run(e.postId, e.status, e.at, e.postUrl || '');
  sql.exec('COMMIT');

  const latest = new Map(sql.prepare(`SELECT post_id, views, likes, comments, shares, saves, fetched_at FROM metrics m
    WHERE fetched_at = (SELECT MAX(fetched_at) FROM metrics WHERE post_id = m.post_id)`).all().map((m) => [m.post_id, m]));
  const header = [...POST_COLUMNS, 'views', 'likes', 'comments', 'shares', 'saves', 'metrics_at'];
  const withMetrics = rows.map((row) => {
    const m = latest.get(row[0]) || {};
    return [...row, m.views, m.likes, m.comments, m.shares, m.saves, m.fetched_at];
  });
  await writeFile(path.join(outDir, 'posts.csv'), csv([header, ...withMetrics]));
  sql.close();
  console.log(`База выгружена: ${Object.keys(db.posts).length} задач, ${Object.keys(db.accounts).length} аккаунт(ов).`);
  console.log(`SQLite: ${path.join(outDir, 'board.sqlite')}\nCSV: ${path.join(outDir, 'posts.csv')}`);
}

async function scrape(url) {
  const key = process.env.SCRAPE_CREATORS_API_KEY;
  if (!key) fail('нет SCRAPE_CREATORS_API_KEY (добавь в .env.local или запусти с --env-file)');
  const endpoint = /tiktok\.com/.test(url)
    ? `https://api.scrapecreators.com/v2/tiktok/video?url=${encodeURIComponent(url)}`
    : `https://api.scrapecreators.com/v1/instagram/post?url=${encodeURIComponent(url)}`;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const response = await fetch(endpoint, { headers: { 'x-api-key': key } });
    if (response.ok) {
      const data = await response.json();
      const tt = data.aweme_detail?.statistics;
      if (tt) return { views: tt.play_count, likes: tt.digg_count, comments: tt.comment_count, shares: tt.share_count, saves: tt.collect_count };
      const ig = data.data?.xdt_shortcode_media;
      if (ig) {
        return {
          views: ig.video_play_count ?? ig.video_view_count ?? null,
          likes: ig.edge_media_preview_like?.count ?? null,
          comments: ig.edge_media_to_parent_comment?.count ?? ig.edge_media_to_comment?.count ?? null,
          shares: null,
          saves: null
        };
      }
      return null;
    }
    if (response.status < 500 && response.status !== 429) return null;
    await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
  }
  return null;
}

async function metrics(_, flags) {
  await exportDb(_, flags);
  const { sql } = await openSqlite(flags);
  const posts = sql.prepare("SELECT id, post_url FROM posts WHERE status = 'published' AND post_url <> ''").all();
  const insert = sql.prepare('INSERT INTO metrics VALUES (?, ?, ?, ?, ?, ?, ?)');
  const now = new Date().toISOString();
  let done = 0;
  for (const post of posts) {
    if (!/tiktok\.com|instagram\.com/.test(post.post_url)) continue;
    const m = await scrape(post.post_url);
    if (!m) { console.log(`#${post.id}: метрики не получены (${post.post_url})`); continue; }
    insert.run(post.id, now, m.views, m.likes, m.comments, m.shares, m.saves);
    done += 1;
    console.log(`#${post.id}: ${m.views ?? '—'} просмотров, ${m.likes ?? '—'} лайков, ${m.saves ?? '—'} сохранений`);
  }
  sql.close();
  console.log(`Метрики: ${done} из ${posts.length} опубликованных со ссылкой.`);
  await exportDb(_, flags);
}

const HELP = `Доска выкладки
  accounts                                  аккаунты и ссылки для телефонов
  add-account <platform> <@handle> [--product X] [--name X]
  remove-account <@handle>                  убрать аккаунт без активных задач
  send <задание.json> [--dry-run] [--by claude|codex] [--keep-png] [--allow-duplicate]
  list [--account @h] [--status todo|published] [--all] [--json]
  status <id> <todo|published|cancelled> [--url https://...]
  cancel <id> [id…]                         снять задачи с доски
  link [@handle]                            ссылка на доску
  export [--out папка]                      база в data/board.sqlite и data/posts.csv
  metrics                                   свежие просмотры опубликованных постов (ScrapeCreators)`;

const [command, ...rest] = process.argv.slice(2);
const { args, flags } = parseArgs(rest);
const commands = {
  send, accounts, list: listPosts, status: changeStatus, cancel, export: exportDb, metrics,
  'add-account': addAccount,
  'remove-account': removeAccount,
  link: async ([handle]) => {
    if (!handle) { console.log(boardLink()); return; }
    const { db } = await readDb();
    const resolved = resolveAccount(db, handle);
    if (resolved.error) fail(resolved.error);
    console.log(boardLink({ account: resolved.account.key }));
  }
};
if (!commands[command]) { console.log(HELP); process.exit(command ? 1 : 0); }
await commands[command](args, flags);

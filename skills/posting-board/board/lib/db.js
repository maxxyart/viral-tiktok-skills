// База доски: JSON в Vercel Blob, каждая запись — новая неизменяемая версия.
// Две записи одновременно: вторая получит «уже существует», перечитает базу и повторит.
import { get, head, put, del, list, BlobNotFoundError } from '@vercel/blob';
import { createHash } from 'node:crypto';

export const STATUSES = ['todo', 'published', 'cancelled'];

export const PLATFORMS = {
  tiktok: { label: 'TikTok', profile: (h) => `https://www.tiktok.com/@${h}` },
  instagram: { label: 'Instagram', profile: (h) => `https://www.instagram.com/${h}/` },
  youtube: { label: 'YouTube', profile: (h) => `https://www.youtube.com/@${h}` },
  threads: { label: 'Threads', profile: (h) => `https://www.threads.net/@${h}` },
  facebook: { label: 'Facebook', profile: (h) => `https://www.facebook.com/${h}` },
  x: { label: 'X', profile: (h) => `https://x.com/${h}` }
};

const KEEP_VERSIONS = 40;

// Папка базы зависит от токена хранилища: по ссылке на картинку её не угадать.
function dbDir(token = process.env.BLOB_READ_WRITE_TOKEN) {
  if (!token) throw new Error('Нет BLOB_READ_WRITE_TOKEN: подключи Blob-хранилище к проекту.');
  return `db/${createHash('sha256').update(token).digest('hex').slice(0, 24)}`;
}
const versionPath = (rev) => `${dbDir()}/${String(rev).padStart(8, '0')}.json`;
const pointerPath = () => `${dbDir()}/head.json`;

export function emptyDb() {
  return { version: 1, nextId: 1, accounts: {}, posts: {}, events: [] };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = async (result) => JSON.parse(await new Response(result.stream).text());
let knownRev = 0;

// head() идёт в API, а не в CDN, поэтому видит свежие версии сразу.
async function exists(rev) {
  try {
    await head(versionPath(rev));
    return true;
  } catch (error) {
    if (error instanceof BlobNotFoundError) return false;
    throw error;
  }
}

async function pointer() {
  try {
    const result = await get(pointerPath(), { access: 'public' });
    return result ? (await json(result)).rev || 0 : 0;
  } catch {
    return 0;
  }
}

async function latestByList() {
  let rev = 0;
  let cursor;
  do {
    const page = await list({ prefix: `${dbDir()}/`, limit: 1000, cursor });
    for (const blob of page.blobs) {
      const match = /\/(\d{8})\.json$/.exec(blob.pathname);
      if (match) rev = Math.max(rev, Number(match[1]));
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return rev;
}

export async function readDb() {
  let rev = Math.max(knownRev, await pointer());
  while (await exists(rev + 1)) rev += 1;
  if (rev === 0) return { db: emptyDb(), rev: 0 };
  let result = await get(versionPath(rev), { access: 'public' });
  if (!result) {
    rev = await latestByList();
    result = rev ? await get(versionPath(rev), { access: 'public' }) : null;
    if (!result) return { db: emptyDb(), rev: 0 };
  }
  knownRev = rev;
  return { db: await json(result), rev };
}

export async function updateDb(mutate, attempts = 8) {
  for (let attempt = 1; ; attempt += 1) {
    const { db, rev } = await readDb();
    const result = await mutate(db);
    db.rev = rev + 1;
    db.updatedAt = new Date().toISOString();
    try {
      await put(versionPath(rev + 1), JSON.stringify(db), {
        access: 'public', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: false, cacheControlMaxAge: 31536000
      });
    } catch (error) {
      if (attempt >= attempts || !/exist/i.test(error.message)) throw error;
      knownRev = rev + 1;
      await sleep(60 * attempt + Math.random() * 120);
      continue;
    }
    knownRev = rev + 1;
    await Promise.allSettled([
      put(pointerPath(), JSON.stringify({ rev: rev + 1 }), {
        access: 'public', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60
      }),
      rev + 1 > KEEP_VERSIONS ? del(versionPath(rev + 1 - KEEP_VERSIONS)) : null
    ]);
    return result;
  }
}

export function accountKey(platform, handle) {
  return `${platform}-${handle}`;
}

// Принимает @handle, platform:handle или ссылку на профиль.
export function parseAccount(input) {
  let value = String(input || '').trim();
  let platform = '';
  const url = /^(?:https?:\/\/)?(?:www\.|m\.)?(tiktok|instagram|youtube|threads|facebook|x)\.(?:com|net)\/@?([^/?#]+)/i.exec(value);
  if (url) return { platform: url[1].toLowerCase(), handle: url[2].toLowerCase() };
  const prefixed = /^([a-z]+)[:\s]+(.+)$/i.exec(value);
  if (prefixed && PLATFORMS[prefixed[1].toLowerCase()]) {
    platform = prefixed[1].toLowerCase();
    value = prefixed[2];
  }
  const handle = value.replace(/^@/, '').trim().toLowerCase();
  return { platform, handle };
}

export function resolveAccount(db, input) {
  const { platform, handle } = parseAccount(input);
  const accounts = Object.values(db.accounts);
  const matches = accounts.filter((a) => a.handle === handle && (!platform || a.platform === platform));
  if (matches.length === 1) return { account: matches[0] };
  if (matches.length > 1) return { error: `@${handle} есть на нескольких платформах: ${matches.map((a) => a.key).join(', ')}. Укажи платформу, например tiktok:@${handle}.` };
  const known = accounts.map((a) => `${a.platform}:@${a.handle}`).join(', ') || 'аккаунтов пока нет';
  return { error: `Аккаунт @${handle || '?'} не найден. Есть: ${known}.`, platform, handle };
}

export function publicPost(post, db) {
  const account = db.accounts[post.accountKey] || {};
  return { ...post, platform: account.platform, handle: account.handle, product: post.product || account.product || '' };
}

export function boardView(db) {
  const posts = Object.values(db.posts)
    .filter((post) => post.status !== 'cancelled')
    .map((post) => publicPost(post, db));
  const accounts = Object.values(db.accounts).map((account) => ({
    ...account,
    url: PLATFORMS[account.platform]?.profile(account.handle) || ''
  }));
  return { accounts, posts, updatedAt: db.updatedAt || null };
}

export function setStatus(db, id, status, postUrl) {
  const post = db.posts[id];
  if (!post) throw Object.assign(new Error(`Задачи #${id} нет.`), { code: 404 });
  if (!STATUSES.includes(status)) throw Object.assign(new Error('Неизвестный статус.'), { code: 400 });
  const now = new Date().toISOString();
  if (status !== post.status) {
    post.status = status;
    post.statusAt = now;
    post.publishedAt = status === 'published' ? now : '';
  }
  if (status !== 'published') post.postUrl = '';
  else if (postUrl !== undefined) post.postUrl = postUrl;
  db.events.push({ postId: id, status, at: now, postUrl: post.postUrl || '' });
  return post;
}

export function checkKey(req) {
  const expected = process.env.BOARD_KEY;
  if (!expected) return true;
  return req.headers['x-board-key'] === expected;
}

export function noStore(res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

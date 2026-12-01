import { checkKey, noStore, publicPost, setStatus, updateDb } from '../lib/db.js';

function cleanUrl(value) {
  if (value === undefined) return undefined;
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.length > 500 || !/^https?:\/\/\S+$/i.test(text)) throw Object.assign(new Error('Ссылка на пост должна начинаться с https://'), { code: 400 });
  return text;
}

export default async function handler(req, res) {
  noStore(res);
  if (!checkKey(req)) return res.status(401).json({ error: 'Открой доску по полной ссылке с ключом.' });
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Метод не поддерживается.' });
  }
  const { id, status, postUrl } = req.body || {};
  if (!['todo', 'published'].includes(status)) return res.status(400).json({ error: 'Некорректный статус.' });
  try {
    const url = cleanUrl(postUrl);
    const post = await updateDb((db) => publicPost({ ...setStatus(db, String(id), status, url) }, db));
    return res.status(200).json({ post });
  } catch (error) {
    if (error.code) return res.status(error.code).json({ error: error.message });
    console.error('Failed to save status:', error);
    return res.status(503).json({ error: 'Не удалось сохранить. Повтори через пару секунд.' });
  }
}

import { boardView, checkKey, noStore, readDb } from '../lib/db.js';

export default async function handler(req, res) {
  noStore(res);
  if (!checkKey(req)) return res.status(401).json({ error: 'Открой доску по полной ссылке с ключом.' });
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Метод не поддерживается.' });
  }
  try {
    const { db } = await readDb();
    return res.status(200).json(boardView(db));
  } catch (error) {
    console.error('Failed to read board:', error);
    return res.status(503).json({ error: 'База временно недоступна. Обнови страницу через минуту.' });
  }
}

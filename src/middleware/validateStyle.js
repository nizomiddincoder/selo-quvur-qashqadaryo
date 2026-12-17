/**
 * Server tomonida "ko'rinish" maydonlarini tekshirish: rang, ikonka, nom,
 * muhimlik. Bu qiymatlar ko'p joyda style="..." / class="..." / HTML
 * ichiga tushadi — ko'rinishda escape qilinsa ham, bazaga zararli qiymat
 * umuman yozilmasligi kerak (ikki qatlamli himoya).
 */
const COLOR_RE = /^#[0-9a-f]{3,8}$/i;
const ICON_RE = /^(fa[srlbd]? )?fa-[a-z0-9-]{1,40}$/i;
const PRIORITIES = ['low', 'normal', 'medium', 'high', 'urgent'];

function validateStyleFields(req, res, next) {
  const b = req.body;
  if (!b || typeof b !== 'object' || !['POST', 'PUT', 'PATCH'].includes(req.method)) return next();
  if (b.color !== undefined && b.color !== null && b.color !== '' && !(typeof b.color === 'string' && COLOR_RE.test(b.color.trim()))) {
    return res.status(400).json({ message: "Rang #RRGGBB formatida bo'lishi kerak" });
  }
  if (b.icon !== undefined && b.icon !== null && b.icon !== '' && !(typeof b.icon === 'string' && ICON_RE.test(b.icon.trim()))) {
    return res.status(400).json({ message: "Ikonka noto'g'ri" });
  }
  if (b.priority !== undefined && b.priority !== null && b.priority !== '' && !PRIORITIES.includes(b.priority)) {
    return res.status(400).json({ message: "Muhimlik darajasi noto'g'ri" });
  }
  // Bosqich/doska/ustun nomlari — qisqa yorliq, teg belgisi kerak emas.
  if (b.name !== undefined && b.name !== null) {
    if (typeof b.name !== 'string' || b.name.length > 120) return res.status(400).json({ message: "Nom noto'g'ri (120 belgigacha)" });
    if (/[<>]/.test(b.name)) return res.status(400).json({ message: "Nom ichida < > belgilari bo'lishi mumkin emas" });
  }
  // Sarlavhalarda "<" oddiy matn bo'lishi mumkin ("Narx < 100") — faqat uzunlik;
  // chiqishda baribir escape qilinadi.
  if (b.title !== undefined && b.title !== null && (typeof b.title !== 'string' || b.title.length > 500)) {
    return res.status(400).json({ message: "Sarlavha noto'g'ri (500 belgigacha)" });
  }
  next();
}

module.exports = { validateStyleFields };

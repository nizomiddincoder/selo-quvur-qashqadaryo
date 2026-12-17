// QUVUR sozlamalari (kalit-qiymat). Mijozdan aniqlanadigan qiymatlar shu yerda — kodga qattiq yozilmaydi.
// Maxfiy kalitlar (Eskiz, Telegram, AI) Selo'ning Integratsiyalar sahifasida / .env da saqlanadi.
const prisma = require('../../config/database');

const DEFAULTS = {
  sale_unit: 'metr',                 // metr | kg | o'ram (yangi quvur turi uchun standart birlik)
  default_credit_days: '15',
  company_name: 'Selo Biznes',
  // SMS (muddati o'tgan nasiya)
  sms_enabled: 'false',
  sms_days_after: '1',               // to'lov sanasidan necha kun keyin
  sms_send_time: '10:00',
  sms_template: "Hurmatli {ism}, {summa} so'm to'lov muddati {sana} da o'tdi. Iltimos, to'lovni amalga oshiring. {kompaniya}",
  // Telegram
  digest_time: '09:00',              // muddati o'tgan qarzlar dayjesti
  // Davomat
  work_start: '09:00',
  work_days: '1,2,3,4,5,6',          // 0=Yakshanba ... 6=Shanba
  late_threshold_min: '10',
  geo_enabled: 'false',
  geo_lat: '',
  geo_lng: '',
  geo_radius_m: '200',
};

async function all(tenantId) {
  const rows = await prisma.pipeSetting.findMany({ where: { tenantId } });
  const out = { ...DEFAULTS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}
const get = async (tenantId, key) => (await all(tenantId))[key];
const getNum = async (tenantId, key) => Number(await get(tenantId, key)) || 0;
const getBool = async (tenantId, key) => (await get(tenantId, key)) === 'true';

async function set(tenantId, key, value) {
  if (!(key in DEFAULTS)) return false;
  await prisma.pipeSetting.upsert({
    where: { tenantId_key: { tenantId, key } },
    update: { value: String(value) },
    create: { tenantId, key, value: String(value) },
  });
  return true;
}

module.exports = { DEFAULTS, all, get, getNum, getBool, set };

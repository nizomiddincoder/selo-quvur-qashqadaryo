'use strict';

/**
 * leadFields — lead-forma javoblarini sdelka maydonlariga moslash.
 *
 * Target (Meta), Yuboraman, Make, sayt formasidan lead tushganda ism va
 * telefon leadService'da ajratiladi. Qolgan savol-javoblar shu yerda
 * korxonaning "Sdelka ichi" sozlamasiga (dealFormConfig.leads) qarab
 * joylashtiriladi:
 *   • tanish savol  → biriktirilgan maydonga (qo'lda yoki avtomatik c_xxxx,
 *                     yoki standart: shahar, manzil, email, mahsulot, summa, izoh);
 *   • yangi savol   → (avtomatik rejimda) maydon O'ZI yaratiladi va keyingi
 *                     leadlar ham shu maydonga tushadi. Forma 3 haftadan keyin
 *                     o'zgarsa — yangi savollar uchun yangi maydonlar paydo bo'ladi,
 *                     eskilari joyida qoladi (admin ularni birlashtirishi mumkin);
 *   • "Yozilmasin"  → javob tashlanadi;
 *   • biriktirilmagan (avtomatik rejim o'chiq yoki maydonlar chegarasi to'lgan)
 *                   → javob avvalgidek savol nomi bilan saqlanadi — hech narsa yo'qolmaydi.
 *
 * Sozlama faqat YANGI savol kelganda yoziladi (har leadda emas) va qator
 * qulfi (SELECT … FOR UPDATE) ostida — bir vaqtda kelgan ikki lead bitta
 * savol uchun ikkita maydon yaratib qo'ymaydi.
 */

const prisma = require('../config/database');
const dealFields = require('../config/dealFields');

const MAX_ANSWERS = 50;
const MAX_VALUE = 500;

// Savol nomidan maydon nomi: "biznesingiz_qanday_sohada?" → "Biznesingiz qanday sohada"
function savolNomi(q) {
  let s = String(q == null ? '' : q).trim();
  // Ichma-ich payload kaliti ("answers.biznes_turi") — oxirgi qismi savolning o'zi
  const dot = s.lastIndexOf('.');
  if (dot > 0 && !/\s/.test(s.slice(0, dot)) && s.slice(dot + 1).length >= 3) s = s.slice(dot + 1);
  s = s.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim().replace(/[\s?:.!,;-]+$/, '');
  if (!s) s = 'Savol';
  return (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 60);
}

// Savol emas, texnik ma'lumot (sayt formasi qo'shadigan UTM teglari va sahifa
// manzili — siteForm.UTM_LABELS / PAGE_LABEL) — maydon yaratilmaydi, avvalgidek saqlanadi
function texnikmi(kalit) {
  return /^(utm|saytsahifasi|pageurl|referrer)/.test(kalit);
}

// Yangi savol standart maydonga mos kelsa (hudud, manzil, email, mahsulot) — maydon yaratilmaydi
function standartTaxmin(kalit) {
  if (/email|pochta/.test(kalit)) return 'email';
  if (/mahsulot|tovar|xizmat|product/.test(kalit)) return 'productName';
  if (/manzil|address|adres/.test(kalit)) return 'address';
  if (/hudud|shahar|viloyat|tuman|city|joylash|region|location/.test(kalit)) return 'city';
  return null;
}

function bosh(v) {
  return v === undefined || v === null || String(v).trim() === '';
}

/**
 * Yangi savollarni sozlamaga yozadi (qulf ostida) va yangilangan sozlamani qaytaradi.
 * @returns {Promise<{cfg:object, created:string[]}>}
 */
async function savollarniRoyxatgaOl(tenantId, savollar) {
  return prisma.$transaction(async (tx) => {
    await tx.companySettings.upsert({ where: { tenantId }, update: {}, create: { tenantId } });
    await tx.$queryRaw`SELECT id FROM "CompanySettings" WHERE "tenantId" = ${tenantId} FOR UPDATE`;
    const row = await tx.companySettings.findUnique({ where: { tenantId }, select: { dealFormConfig: true } });
    const cfg = dealFields.oqi(row && row.dealFormConfig);
    const now = new Date().toISOString();
    const created = [];
    let changed = false;

    for (const q of savollar) {
      const k = dealFields.savolKaliti(q);
      if (!k) continue;
      const e = cfg.leads.map[k];
      if (e && e.t !== '') continue;                    // parallel so'rov allaqachon biriktirdi
      if (!cfg.leads.auto) {
        if (!e) { cfg.leads.map[k] = { q: String(q).slice(0, 200), t: '', since: now }; changed = true; }
        continue;
      }
      let t = standartTaxmin(k);
      if (!t) {
        if (cfg.custom.length >= dealFields.CUSTOM_MAX) {
          t = '';                                       // chegara — javob savol nomi bilan saqlanadi
        } else {
          const m = { key: dealFields.yangiKalit(), label: savolNomi(q), type: 'text', required: false, from: 'lead', q: String(q).slice(0, 200) };
          // Bir xil nomli maydon bo'lsa — ajratib turish uchun raqam qo'shiladi
          const nomlar = new Set(cfg.custom.map(c => c.label.toLowerCase()));
          for (let i = 2; nomlar.has(m.label.toLowerCase()) && i < 50; i++) m.label = savolNomi(q).slice(0, 56) + ' ' + i;
          cfg.custom.push(m);
          // Javoblar mijoz haqida — "Mijoz ma'lumotlari" bo'limiga (admin keyin ko'chiradi)
          const g = cfg.layout.fields.client ? 'client' : cfg.layout.groups[0];
          cfg.layout.fields[g].push(m.key);
          t = m.key;
          created.push(m.label);
        }
      }
      cfg.leads.map[k] = { q: String(q).slice(0, 200), t, since: (e && e.since) || now };
      changed = true;
    }

    if (changed) {
      // oqi() orqali o'tkazamiz — yozilayotgan sozlama doim toza bo'lsin
      const clean = dealFields.oqi(JSON.stringify(cfg));
      await tx.companySettings.update({ where: { tenantId }, data: { dealFormConfig: JSON.stringify(clean) } });
      return { cfg: clean, created };
    }
    return { cfg, created };
  }, { timeout: 10000 });
}

/**
 * Lead javoblarini sdelka maydonlariga joylashtiradi.
 * @param {number} tenantId
 * @param {object} answers  { "savol": "javob" } — ism/telefon kabi texnik maydonlarsiz
 * @returns {Promise<{customFields:object, client:{city?:string,address?:string,email?:string},
 *                    productName:string|null, amount:number|null, noteLines:string[], created:string[]}>}
 */
async function applyAnswers(tenantId, answers) {
  const res = { customFields: {}, client: {}, productName: null, amount: null, noteLines: [], created: [] };
  const entries = Object.entries(answers && typeof answers === 'object' ? answers : {})
    .filter(([k, v]) => k && !bosh(v) && !['__proto__', 'constructor', 'prototype'].includes(k))
    .slice(0, MAX_ANSWERS)
    .map(([k, v]) => [k, String(typeof v === 'object' ? JSON.stringify(v) : v).trim().slice(0, MAX_VALUE)]);
  if (!entries.length) return res;

  const row = await prisma.companySettings.findFirst({ where: { tenantId }, select: { dealFormConfig: true } });
  let cfg = dealFields.oqi(row && row.dealFormConfig);

  const yangi = entries.map(([k]) => k).filter(k => {
    if (texnikmi(dealFields.savolKaliti(k))) return false;
    const e = cfg.leads.map[dealFields.savolKaliti(k)];
    return !e || (e.t === '' && cfg.leads.auto);
  });
  if (yangi.length) {
    const r = await savollarniRoyxatgaOl(tenantId, yangi);
    cfg = r.cfg;
    res.created = r.created;
  }

  const custom = new Map(cfg.custom.map(m => [m.key, m]));
  for (const [q, v] of entries) {
    if (texnikmi(dealFields.savolKaliti(q))) { res.customFields[q] = v; continue; }
    const e = cfg.leads.map[dealFields.savolKaliti(q)];
    const t = e ? e.t : '';
    if (t === '-') continue;
    if (t.startsWith('c_') && custom.has(t)) {
      const m = custom.get(t);
      let val = v;
      if (m.type === 'number') {
        const n = Number(String(v).replace(/[^\d.-]/g, ''));
        if (!Number.isFinite(n) || String(v).replace(/[^\d]/g, '') === '') { res.noteLines.push(`[${m.label}] ${v}`); continue; }
        val = n;
      } else if (m.type === 'bool') {
        val = /^(ha|xa|yes|true|1|bor)$/i.test(v);
      } else if (m.type === 'select' && !(m.options || []).includes(v)) {
        res.noteLines.push(`[${m.label}] ${v}`);        // ro'yxatda yo'q javob yo'qolmasin
        continue;
      }
      // Ikki savol bitta maydonga biriktirilgan bo'lsa — matn javoblari qo'shib yoziladi
      if (res.customFields[t] === undefined) res.customFields[t] = val;
      else if (m.type === 'text') res.customFields[t] = (res.customFields[t] + '; ' + val).slice(0, MAX_VALUE);
    } else if (t === 'city' || t === 'address' || t === 'email') {
      if (!res.client[t]) res.client[t] = v.slice(0, t === 'address' ? 200 : 100);
    } else if (t === 'productName') {
      if (!res.productName) res.productName = v.slice(0, 200);
    } else if (t === 'amount') {
      const n = parseFloat(String(v).replace(/[^\d.]/g, ''));
      if (Number.isFinite(n) && res.amount === null) res.amount = n;
    } else if (t === 'notes') {
      res.noteLines.push(`[${savolNomi(q)}] ${v}`);   // "[..]" — sdelka oynasi buni savol-javob deb qayta chizmaydi
    } else {
      res.customFields[q] = v;                              // biriktirilmagan — avvalgidek savol nomi bilan
    }
  }
  return res;
}

/** Xato bo'lsa ham lead yo'qolmasin: moslash yiqilsa — javoblar avvalgidek saqlanadi. */
async function applyAnswersSafe(tenantId, answers) {
  try {
    return await applyAnswers(tenantId, answers);
  } catch (err) {
    console.error('[Lead maydonlari] Moslashda xato — javoblar savol nomi bilan saqlanadi:', err.message);
    const customFields = {};
    for (const [k, v] of Object.entries(answers || {})) if (!bosh(v)) customFields[k] = String(v).slice(0, MAX_VALUE);
    return { customFields, client: {}, productName: null, amount: null, noteLines: [], created: [] };
  }
}

module.exports = { applyAnswers, applyAnswersSafe, savolNomi, standartTaxmin };

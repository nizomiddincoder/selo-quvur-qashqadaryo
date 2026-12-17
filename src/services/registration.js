/**
 * YANGI KORXONA RO'YXATDAN O'TISHI (SaaS)
 * ═══════════════════════════════════════════════════════════════
 * /register → POST /api/auth/register → registerCompany():
 * BITTA tranzaksiyada —
 *   • Tenant (plan = DEMO_PLAN, trialEndsAt = +TRIAL_DAYS kun, isDemo)
 *   • CompanySettings (companyName, standart xarajat kategoriyalari)
 *   • admin User (parolni almashtirish talab qilinmaydi — o'zi qo'ydi)
 *   • standart voronka + bosqichlar (stageKinds.defaultStagesFor(plan):
 *     tarifda yo'q modulning bosqichi yaratilmaydi)
 *   • ixtiyoriy namuna ma'lumotlar (src/services/demoSeed.js)
 * Biror qadam xato bersa — hech narsa yaratilmaydi.
 *
 * Tenant.slug — faqat identifikator (subdomen/sarlavha orqali tenant
 * tanlash YO'Q, src/middleware/tenant.js): nomdan yasaladi, oxiriga tasodifiy
 * qism qo'shiladi, shunda bir xil nomli ikki korxona to'qnashmaydi.
 */
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const prisma = require('../config/database');
const { defaultStagesFor } = require('../config/stageKinds');
const expenseCategories = require('../config/expenseCategories');
const { validatePassword } = require('../utils/password');
const { normalizePhone } = require('../utils/phone');
const { seedDemoData } = require('./demoSeed');

const TRIAL_DAYS = 14;
const DEMO_PLAN = 'pro';
const DEFAULT_PIPELINE_NAME = 'Asosiy voronka';

const CYR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'j', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'yu', я: 'ya', ў: 'o', қ: 'q', ғ: 'g', ҳ: 'h' };

function slugify(name) {
  const base = String(name || '').toLowerCase()
    .split('').map(ch => (CYR[ch] !== undefined ? CYR[ch] : ch)).join('')
    .replace(/['ʼ’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return (base || 'korxona') + '-' + crypto.randomBytes(3).toString('hex');
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/**
 * Kiritilgan ma'lumotni tekshiradi; xato bo'lsa matn, bo'lmasa tozalangan obyekt.
 */
function validateRegistration(body) {
  const b = body || {};
  // Korxona nomi — Sozlamalar → Kompaniya bilan bir xil (faqat teg belgilari
  // olib tashlanadi; "O'zbek savdo" dagi apostrof qoladi, chiqarishda EJS
  // ekranlaydi). Ism — xodim qo'shishdagi cleanFullName bilan bir xil qoida.
  const companyName = typeof b.companyName === 'string' ? b.companyName.replace(/[<>]/g, '').trim() : '';
  const fullName = typeof b.fullName === 'string' ? b.fullName.replace(/[<>"'`]/g, '').trim() : '';
  const email = typeof b.email === 'string' ? b.email.trim().toLowerCase() : '';
  const phoneRaw = typeof b.phone === 'string' ? b.phone.trim() : '';
  const password = typeof b.password === 'string' ? b.password : '';

  if (companyName.length < 2 || companyName.length > 100) return { error: "Korxona nomi 2–100 belgi bo'lishi kerak" };
  if (fullName.length < 2 || fullName.length > 100) return { error: "Ismingiz 2–100 belgi bo'lishi kerak" };
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return { error: "Email manzili noto'g'ri" };
  const phone = phoneRaw ? normalizePhone(phoneRaw) : null;
  if (phoneRaw && (!phone || phone.replace(/\D/g, '').length < 9 || phone.length > 20)) return { error: "Telefon raqami noto'g'ri" };
  const pwError = validatePassword(password);
  if (pwError) return { error: pwError };

  return {
    value: {
      companyName, fullName, email, phone, password,
      withDemo: b.withDemo === true || b.withDemo === 'true' || b.withDemo === 'on' || b.withDemo === 1 || b.withDemo === '1'
    }
  };
}

class RegistrationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** Prisma P2002 (unique) — aynan email bo'yicha to'qnashuvmi? (slug — tasodifiy, boshqa sabab) */
function isEmailConflict(e) {
  if (!e || e.code !== 'P2002') return false;
  const target = e.meta && e.meta.target;
  const t = Array.isArray(target) ? target.join(',') : String(target || '');
  return /email/i.test(t);
}

/**
 * @returns {Promise<{tenant, admin, pipeline, stages, demo}>}
 */
async function registerCompany({ companyName, fullName, email, phone, password, withDemo }) {
  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } }, select: { id: true } });
  if (existing) throw new RegistrationError(409, "Bu email allaqachon ro'yxatdan o'tgan — tizimga kiring");

  const hashed = await bcrypt.hash(password, 12);
  const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86400000);

  return prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        name: companyName,
        slug: slugify(companyName),
        plan: DEMO_PLAN,
        status: 'active',
        isDemo: true,
        trialEndsAt,
        webhookToken: crypto.randomBytes(24).toString('base64url')
      }
    });
    const tenantId = tenant.id;

    await tx.companySettings.create({
      data: { tenantId, companyName, currency: 'UZS', expenseCategories: JSON.stringify(expenseCategories.standart()) }
    });

    const admin = await tx.user.create({
      data: {
        tenantId, email, password: hashed, fullName, phone,
        role: 'admin', isActive: true, mustChangePassword: false, isPlatformOwner: false
      }
    });

    const pipeline = await tx.pipeline.create({
      data: { tenantId, name: DEFAULT_PIPELINE_NAME, isDefault: true, kind: 'sales', color: '#007AFF', order: 1 }
    });
    await tx.pipelineStage.createMany({
      data: defaultStagesFor(DEMO_PLAN).map(st => ({
        tenantId, pipelineId: pipeline.id, name: st.name, kind: st.kind, color: st.color, order: st.order,
        isDefault: st.isDefault, statusType: st.statusType, isWon: st.isWon, isLost: st.isLost
      }))
    });
    const stages = await tx.pipelineStage.findMany({ where: { pipelineId: pipeline.id }, orderBy: { order: 'asc' } });

    let demo = null;
    if (withDemo) demo = await seedDemoData(tx, { tenantId, adminId: admin.id, pipelineId: pipeline.id, stages });

    return { tenant, admin, pipeline, stages, demo };
  }, { timeout: 30000 });
}

module.exports = { registerCompany, validateRegistration, RegistrationError, isEmailConflict, slugify, TRIAL_DAYS, DEMO_PLAN };

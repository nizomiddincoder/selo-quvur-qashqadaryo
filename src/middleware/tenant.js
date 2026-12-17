const prisma = require('../config/database');
const edition = require('../config/edition');

/**
 * TENANT (KORXONA) ANIQLASH — SaaS rejimi
 * ═══════════════════════════════════════════════════════════════
 * Har so'rovda korxona FAQAT serverdagi ma'lumotdan aniqlanadi:
 *   • sessiya foydalanuvchisi (req.session.user.tenantId) — brauzer;
 *   • Bearer JWT (integratsiya tokeni) — token ichidagi user id → user.tenantId;
 *   • ikkalasi ham bo'lmasa (login/register sahifasi, webhook) — eng birinchi
 *     tenant (bitta korxonali o'rnatmada bu yagona korxona).
 * Ilgari bu yerda subdomen (`kompaniya.selo.uz`) va `X-Tenant-ID` /
 * `X-Tenant-Slug` sarlavhalari ham o'qilardi — ular tashqaridan yuboriladigan
 * qiymat bilan kontekstni almashtirish nuqtasi edi va olib tashlangan.
 *
 * Tenant qatori (plan, trialEndsAt, isDemo, status) tarif va sinov muddati
 * tekshiruvlarida har so'rovda kerak, shuning uchun qisqa muddatga (TTL)
 * keshlanadi. Tarif o'zgarganda invalidateTenantCache(id) chaqiriladi.
 * Testlar TENANT_CACHE_TTL_MS=0 bilan keshni o'chiradi.
 */
const TTL_MS = process.env.TENANT_CACHE_TTL_MS !== undefined
  ? Math.max(0, Number(process.env.TENANT_CACHE_TTL_MS) || 0)
  : 30 * 1000;
const cache = new Map(); // tenantId → { tenant, at }

// webhookToken ATAYIN yo'q: req.tenant res.locals.currentTenant sifatida
// shablonlarga tushadi — maxfiy token u yerda kerak emas (kerak joy uni
// o'zi so'raydi).
const TENANT_SELECT = {
  id: true, name: true, slug: true, plan: true, status: true, trialEndsAt: true, isDemo: true,
  currency: true, logoUrl: true, maxUsers: true, maxDeals: true, settings: true, createdAt: true
};

function fallbackTenant() {
  return { id: 1, name: 'Selo', slug: 'default', plan: edition.EDITION, status: 'active', currency: 'UZS', trialEndsAt: null, isDemo: false };
}

async function getTenant(tenantId) {
  const id = Number(tenantId);
  if (!id) return null;
  const hit = cache.get(id);
  if (hit && (Date.now() - hit.at) < TTL_MS) return hit.tenant;
  let tenant = null;
  try {
    tenant = await prisma.tenant.findUnique({ where: { id }, select: TENANT_SELECT });
  } catch (dbErr) {
    tenant = null; // jadval hali yaratilmagan bo'lsa ham ilova ishlayveradi
  }
  if (tenant) cache.set(id, { tenant, at: Date.now() });
  return tenant;
}

function invalidateTenantCache(tenantId) {
  if (tenantId === undefined) cache.clear();
  else cache.delete(Number(tenantId));
}

/** Kirmagan so'rov uchun — yagona (eng birinchi) korxona. */
async function getFirstTenant() {
  const hit = cache.get('first');
  if (hit && (Date.now() - hit.at) < TTL_MS) return hit.tenant;
  let tenant = null;
  try {
    tenant = await prisma.tenant.findFirst({ orderBy: { id: 'asc' }, select: TENANT_SELECT });
  } catch (dbErr) { tenant = null; }
  if (tenant) cache.set('first', { tenant, at: Date.now() });
  return tenant;
}

/** Bearer JWT bo'lsa — token egasining tenant id'si (imzo tekshirilgan). */
async function tenantIdFromBearer(req) {
  const header = req.headers && req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  try {
    // Lazy: auth.js ham shu modulni ishlatadi (aylanma import bo'lmasin)
    const { tokenUserId } = require('./auth');
    const uid = tokenUserId(header.slice(7));
    if (!uid) return null;
    const u = await prisma.user.findUnique({ where: { id: uid }, select: { tenantId: true } });
    return u ? u.tenantId : null;
  } catch (e) { return null; }
}

/** req.tenant + res.locals + AsyncLocalStorage kontekstini bir joyda yangilaydi. */
function applyTenant(req, res, tenant) {
  req.tenant = tenant;
  if (res && res.locals) res.locals.currentTenant = tenant;
  edition.setCurrentTenant(tenant);
}

/**
 * `protect` (JWT/sessiya) foydalanuvchini aniqlagach chaqiradi: agar so'rov
 * boshida aniqlangan tenant foydalanuvchinikidan farq qilsa, to'g'rilaydi.
 */
async function attachTenant(req, res, tenantId) {
  if (req.tenant && req.tenant.id === Number(tenantId)) return req.tenant;
  const tenant = (await getTenant(tenantId)) || { ...fallbackTenant(), id: Number(tenantId) };
  applyTenant(req, res, tenant);
  return tenant;
}

async function resolveTenant(req, res, next) {
  let tenant = null;
  try {
    // Kirgan foydalanuvchining o'z korxonasi (sessiya — serverda tekshirilgan,
    // mijoz o'zgartira olmaydi).
    let tenantId = (req.user && req.user.tenantId)
      || (req.session && req.session.user && req.session.user.tenantId)
      || null;
    if (!tenantId) tenantId = await tenantIdFromBearer(req);

    tenant = tenantId ? await getTenant(tenantId) : await getFirstTenant();
  } catch (err) {
    console.warn('[Tenant Middleware Warning]', err.message);
  }
  tenant = tenant || fallbackTenant();
  req.tenant = tenant;
  res.locals.currentTenant = tenant;
  // Keyingi middleware/marshrutlar (va ularning async davomi) shu tenant
  // kontekstida ishlaydi — edition.hasModule('x') argumentsiz ham to'g'ri.
  edition.runWithTenant(tenant, () => next());
}

/**
 * Korxona hisobi to'xtatilgan bo'lsa, so'rovni to'xtatadi.
 */
function requireActiveTenant(req, res, next) {
  if (!req.tenant) {
    return res.status(400).json({ success: false, error: 'Tenant context is missing.' });
  }
  if (req.tenant.status === 'suspended' || req.tenant.status === 'past_due') {
    return res.status(403).json({
      success: false,
      error: 'Tashkilot hisobi to\'xtatilgan yoki to\'lov muddati o\'tgan. Iltimos, ma\'muriyatga murojaat qiling.'
    });
  }
  next();
}

module.exports = { resolveTenant, requireActiveTenant, getTenant, attachTenant, invalidateTenantCache, TENANT_SELECT };

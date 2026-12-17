/**
 * VORONKA TURI — YAGONA ANIQLASH JOYI
 * ═══════════════════════════════════════════════════════════════════
 * Pipeline.kind: 'sales' | 'delivery' | 'nasiya' (Sozlamalar → Voronkalar).
 *
 * Sotuv hisobotlari (Tahlil, Oy yopish, Yaxlitlik tekshiruvi, Excel) bitta
 * sdelkani ikki marta — ham sotuv, ham yetkazib berish voronkasida —
 * sanamasligi uchun 'delivery' voronkalarini chiqarib tashlaydi.
 *
 * Ilgari bu qoida uch joyda alohida, voronka NOMIDAGI so'zlar bo'yicha
 * ("zakaz", "yetkaz", "dostav"...) yozilgan edi. Endi tur ustunidan;
 * eski bazalar uchun (hali tur belgilanmagan, hammasi 'sales') nom
 * evristikasi ZAXIRA sifatida qoladi.
 */
const KINDS = ['sales', 'delivery', 'nasiya'];
const KALIT_SOZLAR = ['zakaz', 'yetkaz', 'dostav', 'holat', 'delivery', 'order'];

function togriKind(k) {
  return KINDS.includes(String(k || '')) ? String(k) : null;
}

/**
 * @returns {Promise<Array<{id:number,name:string,isDefault:boolean,kind:string}>>}
 */
async function resolveDeliveryPipelines(prisma, tenantId) {
  const all = await prisma.pipeline.findMany({
    where: { tenantId },
    select: { id: true, name: true, isDefault: true, kind: true },
    orderBy: { id: 'asc' }
  });
  const turBoyicha = all.filter(p => p.kind === 'delivery');
  if (turBoyicha.length) return turBoyicha;
  // Hech bir voronkaga tur berilmagan eski o'rnatma — nom bo'yicha zaxira
  if (all.some(p => p.kind && p.kind !== 'sales')) return [];
  const qoshimcha = all.filter(p => !p.isDefault);
  if (!qoshimcha.length) return [];
  const nomBoyicha = qoshimcha.filter(p => KALIT_SOZLAR.some(k => (p.name || '').toLowerCase().includes(k)));
  if (nomBoyicha.length) return nomBoyicha;
  return qoshimcha.length === 1 ? qoshimcha : [];
}

/** Faqat ID'lar to'plami — filtrlash uchun qulay. */
async function deliveryPipelineIdSet(prisma, tenantId) {
  const rows = await resolveDeliveryPipelines(prisma, tenantId);
  return new Set(rows.map(p => p.id));
}

/** Nasiya shartnomalari voronkasi (bo'lsa) — tur bo'yicha, eski bazada nom bo'yicha. */
async function resolveNasiyaPipeline(prisma, tenantId, excludeId = null) {
  const where = { tenantId, ...(excludeId ? { id: { not: excludeId } } : {}) };
  const turBoyicha = await prisma.pipeline.findFirst({
    where: { ...where, kind: 'nasiya' },
    include: { stages: { orderBy: { order: 'asc' } } }
  });
  if (turBoyicha) return turBoyicha;
  const anyTyped = await prisma.pipeline.count({ where: { tenantId, kind: { not: 'sales' } } });
  if (anyTyped) return null;
  return prisma.pipeline.findFirst({
    where: { ...where, isDefault: false, name: { contains: 'nasiya', mode: 'insensitive' } },
    include: { stages: { orderBy: { order: 'asc' } } }
  });
}

module.exports = { KINDS, togriKind, resolveDeliveryPipelines, deliveryPipelineIdSet, resolveNasiyaPipeline, KALIT_SOZLAR };

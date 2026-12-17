const { fixPostgresSequences } = require('./utils/sequenceSync');

/**
 * Ma'lumot bootstrap'i — server ishga tushganda bajariladi.
 *
 * MUHIM: bu yerda sxema (DDL) O'ZGARTIRILMAYDI. Ilgari shu faylda xom
 * `ALTER TABLE`/`CREATE TABLE IF NOT EXISTS` ro'yxatlari bor edi — ular
 * prisma/migrations/0_init baseline'iga ko'chirildi (audit O-01). Jadval
 * yoki ustun kerak bo'lsa: `npm run db:migrate:dev -- --name <nom>`.
 * Bu funksiya faqat standart QATORLARNI (voronka, bosqichlar, sozlamalar)
 * yo'q bo'lsa yaratadi.
 */
async function runMigrations(prisma) {
  console.log('🔧 DB migration boshlandi...')

  // 0. PostgreSQL sekvensiyalarini oldindan tekshirish va sinxronlash
  await fixPostgresSequences(prisma);

  // 1. Default Pipeline
  try {
    const exists = await prisma.pipeline.findFirst({ where: { isDefault: true } })
    if (!exists) {
      await prisma.pipeline.create({
        data: {
          name: 'Asosiy voronka',
          isDefault: true,
          color: '#007AFF',
          order: 1
        }
      })
      console.log('✅ Default Pipeline yaratildi')
    } else {
      console.log('✅ Default Pipeline mavjud')
    }
  } catch (e) { console.log('ℹ️  Pipeline:', e.message?.slice(0, 80)) }

  // 2. Standart bosqichlar
  //
  // MUHIM QOIDA: bu blok mijozning bosqichlariga HECH QACHON tegmaydi.
  // Bosqichlar butunlay bo'sh bo'lsagina standart 8 tasi yaratiladi.
  // Ilgari bu yerda har ishga tushganda nom bo'yicha o'chirish/tuzatish
  // bor edi — mijoz bosqichni qayta nomlasa yoki o'zinikini qo'shsa,
  // keyingi qayta ishga tushishda u yo'qolib ketardi. Endi bunday emas.
  try {
    const stageKinds = require('./config/stageKinds');
    const pipeline = await prisma.pipeline.findFirst({ where: { isDefault: true } })
    if (pipeline) {
      const stageCount = await prisma.pipelineStage.count({ where: { pipelineId: pipeline.id } })
      if (stageCount === 0) {
        for (const sd of stageKinds.defaultStagesFor(await prisma.tenant.findUnique({ where: { id: pipeline.tenantId }, select: { plan: true } }))) {
          await prisma.pipelineStage.create({
            data: { ...sd, pipelineId: pipeline.id, tenantId: pipeline.tenantId }
          })
        }
        console.log('✅ Standart 8 ta bosqich yaratildi')
      } else {
        console.log('✅ Bosqichlar mavjud — tegilmadi')
      }

      // BIR MARTALIK: kind ustuni yangi qo'shilgani uchun eski bosqichlarda
      // u bo'sh. Nomiga qarab bir marta to'ldiramiz, shunda Nasiya va
      // Qarzdorlik bo'limlari eski o'rnatmalarda ham ishlaydi. Keyin
      // nomga umuman qaralmaydi — mijoz istagancha qayta nomlaydi.
      const kindsizlar = await prisma.pipelineStage.findMany({
        where: { kind: null },
        select: { id: true, name: true }
      })
      let belgilandi = 0
      for (const st of kindsizlar) {
        const k = stageKinds.nomdanTaxmin(st.name)
        if (!k) continue
        await prisma.pipelineStage.update({ where: { id: st.id }, data: { kind: k } }).catch(() => {})
        belgilandi++
      }
      if (belgilandi) console.log(`✅ ${belgilandi} ta eski bosqichga turi belgilandi`)
    }
  } catch (err) {
    console.warn('[db-migrate] bosqichlar:', err.message)
  }

  // 3. Default company settings
  try {
    const settings = await prisma.companySettings.findFirst()
    if (!settings) {
      await prisma.companySettings.create({
        data: { companyName: 'Selo CRM', currency: 'UZS' }
      })
      console.log('✅ Default CompanySettings yaratildi')
    }
  } catch (e) { console.log('ℹ️  CompanySettings:', e.message?.slice(0, 80)) }

  // 4. Admin user — REMOVED. This used to race with
  // initDb.js/ensureDefaultSeed() (which runs later in the same boot
  // sequence): since this step ran first and created a plain admin with no
  // tenantId/isPlatformOwner set, ensureDefaultSeed() then saw "an admin
  // already exists for tenant 1" and skipped its own, more complete seeding
  // entirely — silently producing a first admin that could never see the
  // Platform section. ensureDefaultSeed() is now the single source of
  // truth for bootstrap admin creation; it already reads the same
  // DEFAULT_ADMIN_EMAIL/DEFAULT_ADMIN_PASSWORD env vars.

  // 5. Zakazlar Holati Pipeline — to'g'ri delivery bosqichlari bilan
  try {
    const DLV_STAGES = [
      { name: 'Yangi',          color: '#1565C0', order: 1 },
      { name: 'Taksi kelyapti',  color: '#6A1B9A', order: 2 },
      { name: 'Kutilyapti',     color: '#E65100', order: 3 },
      { name: 'Yolda',          color: '#2E7D32', order: 4 },
      { name: 'Yetib bordi',    color: '#00796B', order: 5 },
    ]
    const DLV_NAMES = DLV_STAGES.map(s => s.name)

    // "zakaz" so'zini o'z ichiga olgan har qanday nomli pipeline (case-insensitive)
    let dlvPipeline = await prisma.pipeline.findFirst({
      where: { name: { contains: 'zakaz', mode: 'insensitive' } },
      include: { stages: { orderBy: { order: 'asc' } } }
    })

    if (!dlvPipeline) {
      dlvPipeline = await prisma.pipeline.create({
        data: { name: 'Zakazlar Holati', isDefault: false, color: '#FF9500', order: 2 }
      })
      dlvPipeline.stages = []
      console.log('✅ Zakazlar Holati pipeline yaratildi')
    }

    const existingNames = (dlvPipeline.stages || []).map(s => s.name)
    const hasWrongStages = existingNames.some(n => !DLV_NAMES.includes(n))

    if (hasWrongStages) {
      // Noto'g'ri stages (default Yangi/Muzokaralar...) o'chirib to'g'rilarini qo'yamiz
      await prisma.pipelineStage.deleteMany({ where: { pipelineId: dlvPipeline.id } })
      for (const s of DLV_STAGES) {
        await prisma.pipelineStage.create({ data: { ...s, pipelineId: dlvPipeline.id } })
      }
      console.log('✅ Zakazlar Holati bosqichlari tuzatildi')
    } else if (existingNames.length < DLV_STAGES.length) {
      for (const s of DLV_STAGES) {
        if (!existingNames.includes(s.name)) {
          await prisma.pipelineStage.create({ data: { ...s, pipelineId: dlvPipeline.id } })
        }
      }
      console.log('✅ Zakazlar Holati bosqichlari qo\'shildi')
    } else {
      console.log('✅ Zakazlar Holati bosqichlari to\'g\'ri')
    }
  } catch (e) { console.log('ℹ️  Zakazlar Holati pipeline:', e.message?.slice(0, 80)) }

  // ── "Qarzdor" bosqichi — Boshlang'ich tarifga Qarzdorlik bo'limi qo'shilgani
  // munosabati bilan. Faqat tarifi 'basic' bo'lgan tenantda va har tenant uchun BIR MARTA
  // (marker: tenants.settings.migrations.debtorStage) — foydalanuvchi keyin
  // bosqichni o'chirsa, qayta ishga tushganda u qaytib kelmaydi. Mavjud
  // bosqichlarga hech qachon tegilmaydi.
  // Tarif tenant darajasida: har tenant o'z tarifi bo'yicha tekshiriladi.
  {
    const edition = require('./config/edition');
    try {
      const tenants = await prisma.tenant.findMany({ select: { id: true, settings: true, plan: true } });
      let qoshildi = 0;
      for (const t of tenants) {
        if (edition.planOf(t) !== 'basic') continue;
        let settings = {};
        try { settings = JSON.parse(t.settings || '{}') || {}; } catch { settings = {}; }
        if (settings.migrations?.debtorStage) continue;
        const pipelines = await prisma.pipeline.findMany({
          where: { isDefault: true, tenantId: t.id },
          include: { stages: { select: { kind: true, order: true } } }
        });
        for (const p of pipelines) {
          if ((p.stages || []).some(s => s.kind === 'debtor')) continue;
          const maxOrder = (p.stages || []).reduce((m, s) => Math.max(m, s.order || 0), 0);
          await prisma.pipelineStage.create({
            data: {
              kind: 'debtor', name: 'Qarzdor', color: '#0EA5E9', order: maxOrder + 1,
              statusType: 'won', isWon: true, isLost: false, isDefault: false,
              pipelineId: p.id, tenantId: p.tenantId
            }
          });
          qoshildi++;
        }
        await prisma.tenant.update({
          where: { id: t.id },
          data: { settings: JSON.stringify({ ...settings, migrations: { ...(settings.migrations || {}), debtorStage: new Date().toISOString() } }) }
        });
      }
      if (qoshildi) console.log(`✅ ${qoshildi} ta pipeline'ga "Qarzdor" bosqichi qo'shildi`);
    } catch (e) { console.log('ℹ️  Qarzdor bosqichi:', e.message?.slice(0, 80)) }
  }

  // 7. Sekvensiyalarni tekshirib to'g'rilash
  await fixPostgresSequences(prisma);

  console.log('✅ DB migration tugadi')
}

module.exports = runMigrations


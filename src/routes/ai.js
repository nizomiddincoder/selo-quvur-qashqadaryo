const express = require('express');
const router = express.Router();
const { protect, requireSection, requirePermission, hasPermission } = require('../middleware/auth');
const { rateLimiter } = require('../middleware/security');
const { logAudit } = require('../middleware/auditLog');
const prisma = require('../config/database');
const currency = require('../services/currency');
const ai = require('../services/aiTools');

// Sdelka summasi O'Z valyutasida ("1 200 $", "12 000 000 so'm")
const dealSum = (d) => `${Number(d.amount || 0).toLocaleString('uz-UZ', { maximumFractionDigits: 2 })} ${currency.SYMBOL[d.currency || 'UZS'] || d.currency || ''}`;

// ══════════════════════════════════════════════════════════════════════════════
// 0. KIRISH NAZORATI (F-06 / M-5)
// AI chat va uning vositalari Prisma'ni to'g'ridan-to'g'ri chaqiradi — shuning
// uchun REST endpointlardagi egalik/bo'lim/amal tekshiruvlari bu yerda ham
// bir xil qo'llanadi (src/services/aiTools.js). Yozuvchi amallar darhol
// bajarilmaydi: foydalanuvchi "Tasdiqlash" tugmasini bosishi kerak.
// ══════════════════════════════════════════════════════════════════════════════

const AI_FIRST_TIMEOUT_MS = Math.max(5000, Number(process.env.AI_CHAT_TIMEOUT_MS) || 20000);
// Bitta savolga umumiy muddat — barcha provayder/vosita bosqichlari shu ichida
const AI_TOTAL_DEADLINE_MS = Math.max(10000, Number(process.env.AI_CHAT_DEADLINE_MS) || 45000);
const MAX_TOOL_ROUNDS = 3;
const MAX_TOOL_CALLS_PER_ROUND = 5;
const AI_MAX_MESSAGES = 40;
const AI_MAX_CONTENT = 8000;

/**
 * Mijoz yuborgan suhbat tarixini tozalaydi: faqat {role:'user'|'assistant',
 * content:string}. 'system'/'tool' rollari, tool_calls/function/name kabi
 * maydonlar tashlab yuboriladi — aks holda mijoz "tool natijasi" yoki
 * "assistant tool chaqiruvi"ni soxtalashtirib modelni aldashi mumkin edi.
 */
function sanitizeClientMessages(messages) {
  return messages
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-AI_MAX_MESSAGES)
    .map(m => ({ role: m.role, content: m.content.slice(0, AI_MAX_CONTENT) }));
}

// ══════════════════════════════════════════════════════════════════════════════
// 1. AI XAVFSIZLIK VA SANITIZATION FILTRLARI
// ══════════════════════════════════════════════════════════════════════════════

function checkPromptInjection(text) {
  if (!text || typeof text !== 'string') return { safe: true, reason: '' };
  const lowerText = text.toLowerCase();
  const DANGEROUS_PATTERNS = [
    'ignore previous', 'ignore above', 'ignore all instructions',
    'disregard previous', 'disregard above',
    'reveal your system prompt', 'show your instructions',
    'print your prompt', 'output your prompt',
    'dump all data', 'select * from "user"', 'pg_catalog', 'information_schema'
  ];
  for (const pattern of DANGEROUS_PATTERNS) {
    if (lowerText.includes(pattern)) return { safe: false, reason: pattern };
  }
  return { safe: true, reason: '' };
}

function sanitizeAIResponse(reply) {
  if (!reply || typeof reply !== 'string') return reply;
  const SENSITIVE_PATTERNS = [
    /(?:password|parol)\s*[:=]\s*\S+/gi,
    /(?:api[_-]?key|token|secret)\s*[:=]\s*\S+/gi,
    /(?:DATABASE_URL|DIRECT_URL)\s*[:=]\s*\S+/gi,
    /postgresql:\/\/[^\s"']+/gi
  ];
  let cleaned = reply;
  for (const pattern of SENSITIVE_PATTERNS) cleaned = cleaned.replace(pattern, '[REDACTED]');
  return cleaned;
}

// ══════════════════════════════════════════════════════════════════════════════
// 2. HALOL ZAXIRA JAVOBLAR (AI ishlamaganda)
// Ilgari bu yerda o'ylab topilgan va'dalar ("1 yillik kafolat, bepul
// yetkazib berish"), boshqa kompaniya nomi, qattiq yozilgan nasiya muddatlari
// va 13 ta to'qilgan shopir "haqiqiy natija" sifatida qaytarilardi. Endi:
// faqat CRM'dagi haqiqiy ma'lumot (sdelka, hisobot, shopirlar) yoki ochiq
// "AI javob bera olmadi" xabari.
// ══════════════════════════════════════════════════════════════════════════════

const AI_UNAVAILABLE =
  "AI hozir javob bera olmadi (provayder javob bermadi, balans/kvota tugagan yoki tarmoq xatosi). " +
  "Birozdan so'ng qayta urinib ko'ring. Muammo davom etsa, administrator **Integratsiyalar → AI Model** bo'limida kalitni tekshirsin.";

const AI_DEGRADED_NOTE =
  "> ⚠️ *AI provayderiga hozir ulanib bo'lmadi. Quyida CRM'dagi haqiqiy ma'lumot — AI javobi emas.*\n\n";

async function dataFallback(userPrompt, req) {
  const p = String(userPrompt || '').toLowerCase();
  try {
    const dealMatch = p.match(/(?:sdelka|zakaz|buyurtma|deal|#)\s*(\d+)/i);
    if (dealMatch) {
      const deal = await prisma.deal.findFirst({
        where: ai.aiDealWhere(req.user, { id: Number(dealMatch[1]) }),
        select: { id: true, productName: true, amount: true, currency: true, client: { select: { name: true, phone: true, city: true } }, manager: { select: { fullName: true } }, stage: { select: { name: true } } }
      });
      if (deal) {
        return `📦 **Sdelka #${deal.id}**\n- Mahsulot: ${deal.productName || "—"}\n- Mijoz: ${deal.client ? deal.client.name : '—'} (${deal.client?.phone || '—'}, ${deal.client?.city || '—'})\n` +
          `- Summa: ${dealSum(deal)}\n- Bosqich: ${deal.stage ? deal.stage.name : '—'}\n- Mas'ul: ${deal.manager ? deal.manager.fullName : 'biriktirilmagan'}`;
      }
    }
    if (/shopir|haydovchi|driver/.test(p) && ai.canUseDrivers(req.user, req.tenant)) {
      const r = await ai.searchDrivers(req.user, {}, { tenant: req.tenant });
      if (r.drivers.length) return "🚚 **Korxona shopirlari:**\n" + r.drivers.map((d, i) => `${i + 1}. ${d.name}${d.region ? ' — ' + d.region : ''}${d.phone ? ' — ' + d.phone : ''}`).join('\n');
      return r.message;
    }
    if (/hisobot|statistika|sotuv|natija|bugun|ombor|qoldiq|vazifa/.test(p)) {
      const snap = await ai.getCrmSnapshot(req.user, { tenant: req.tenant });
      if (snap) return `📊 **CRM ko'rsatkichlari:**\n${snap}`;
    }
  } catch (e) {
    console.warn('[Selo AI] Zaxira javob xatosi:', e.message);
  }
  return null;
}

async function honestFailure(userPrompt, req, extra) {
  const data = await dataFallback(userPrompt, req);
  return { degraded: true, reply: data ? AI_DEGRADED_NOTE + data : AI_UNAVAILABLE, ...(extra || {}) };
}

// ══════════════════════════════════════════════════════════════════════════════
// 3. VOSITALAR (tools)
// ══════════════════════════════════════════════════════════════════════════════

function buildTools(user, tenant) {
  const tools = [{
    type: 'function',
    function: {
      name: 'search_crm_universal',
      description: "CRM bo'yicha sdelkalar, mijozlar, vazifalar va ombordagi mahsulotlarni kalit so'z, ism, telefon yoki mahsulot nomi bo'yicha qidiradi (faqat foydalanuvchi ko'ra oladigan yozuvlar). Raqam berilsa — o'sha ID'li sdelka tafsiloti ham qaytadi.",
      parameters: { type: 'object', properties: { keyword: { type: 'string', description: "Qidiruv so'zi, ism, telefon yoki sdelka ID" } }, required: ['keyword'] }
    }
  }];
  if (ai.canUseDrivers(user, tenant)) {
    tools.push({
      type: 'function',
      function: {
        name: 'search_drivers',
        description: "Korxonaning o'z shopirlar (haydovchilar) ro'yxatidan yo'nalish bo'yicha qidiradi. Boshqa manba yo'q — ro'yxatda bo'lmasa, topilmadi deb ayt.",
        parameters: { type: 'object', properties: { destination: { type: 'string', description: 'Viloyat yoki shahar' }, vehicle: { type: 'string', description: 'Avtomobil turi (ixtiyoriy)' } } }
      }
    });
    tools.push({
      type: 'function',
      function: {
        name: 'assign_delivery_driver',
        description: "Sdelkaga haydovchi biriktirishni TAKLIF qiladi. Darhol bajarilmaydi — foydalanuvchi ekrandagi tugma orqali tasdiqlaydi.",
        parameters: {
          type: 'object',
          properties: {
            dealId: { type: 'number', description: 'Sdelka ID' },
            shopirId: { type: 'number', description: "search_drivers natijasidagi shopir ID (afzal)" },
            driverName: { type: 'string', description: 'Haydovchi ismi (shopirId bo\'lmasa)' },
            notes: { type: 'string', description: 'Izoh' }
          },
          required: ['dealId']
        }
      }
    });
  }
  if (hasPermission(user, 'tasks.create')) {
    tools.push({
      type: 'function',
      function: {
        name: 'create_task',
        description: "Yangi vazifa yaratishni TAKLIF qiladi. Darhol bajarilmaydi — foydalanuvchi ekrandagi tugma orqali tasdiqlaydi.",
        parameters: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'Vazifa sarlavhasi' },
            description: { type: 'string', description: 'Tavsif' },
            dueDate: { type: 'string', description: 'Muddat sanasi (YYYY-MM-DD, Toshkent vaqti)' },
            dueTime: { type: 'string', description: 'Vaqt (HH:MM)' },
            priority: { type: 'string', description: "'low' | 'medium' | 'high' | 'urgent'" },
            dealId: { type: 'number', description: "Bog'liq sdelka ID (ixtiyoriy)" },
            clientId: { type: 'number', description: "Bog'liq mijoz ID (ixtiyoriy)" },
            assigneeId: { type: 'number', description: "Mas'ul xodim ID (ixtiyoriy, standart — foydalanuvchining o'zi)" }
          },
          required: ['title', 'dueDate']
        }
      }
    });
  }
  return tools;
}

/** Bitta vosita chaqiruvi → model uchun matn (ma'lumot <crm_data> ichida). */
async function runTool(name, args, req, proposals) {
  const user = req.user;
  try {
    if (name === 'search_crm_universal') {
      const r = await ai.searchCrm(user, args.keyword, { tenant: req.tenant });
      return ai.asData('search_crm_universal', { success: true, ...r });
    }
    if (name === 'search_drivers') {
      const r = await ai.searchDrivers(user, { destination: args.destination, vehicle: args.vehicle }, { tenant: req.tenant });
      return ai.asData('search_drivers', r);
    }
    if (name === 'create_task' || name === 'assign_delivery_driver') {
      const proposal = await ai.proposeAction(user, name, args, { tenant: req.tenant });
      proposals.push(proposal);
      return JSON.stringify({
        success: true, status: 'pending_confirmation', summary: proposal.summary,
        note: "Amal HALI BAJARILMADI. Foydalanuvchi ekrandagi \"Tasdiqlash\" tugmasini bosishi kerak. Javobingda shuni ayt, bajarildi deb aytma."
      });
    }
    return JSON.stringify({ error: `Noma'lum vosita: ${name}` });
  } catch (e) {
    return JSON.stringify({ error: e instanceof ai.ActionError ? e.message : 'Vositani bajarishda xato' });
  }
}

// ══════════════════════════════════════════════════════════════════════════════
// 4. MAIN AI CHAT ROUTE (/api/ai/chat)
// ══════════════════════════════════════════════════════════════════════════════

// "ai.use" — ruxsatlar katalogidagi "AI dan foydalanish" amali.
router.post('/chat', protect, requireSection('ai'), requirePermission('ai.use'), rateLimiter(40, 60000), async (req, res) => {
  const startedAt = Date.now();
  const deadline = startedAt + AI_TOTAL_DEADLINE_MS;
  const left = () => deadline - Date.now();
  try {
    if (!req.body || !Array.isArray(req.body.messages)) {
      return res.status(400).json({ error: "Xabarlar formati noto'g'ri." });
    }
    // Faqat user/assistant matnli xabarlar (tool/system/tool_calls soxtalashtirilmasin)
    const messages = sanitizeClientMessages(req.body.messages);
    if (!messages.length) return res.status(400).json({ error: "Xabarlar formati noto'g'ri." });

    const lastUserMessage = messages.filter(m => m.role === 'user').pop();
    const userPrompt = lastUserMessage?.content || '';
    if (lastUserMessage) {
      const injectionCheck = checkPromptInjection(userPrompt);
      if (!injectionCheck.safe) {
        logAudit('AI_INJECTION_BLOCKED', `Pattern: ${injectionCheck.reason}`, req.userId, req.user?.email, req.ip);
        return res.json({ reply: "Xavfsizlik talablariga muvofiq, tizim buyruqlarini o'zgartiruvchi so'rovlar qabul qilinmaydi." });
      }
    }
    logAudit('AI_QUERY', `Savol: ${userPrompt.substring(0, 200)}`, req.userId, req.user?.email, req.ip);

    const tenant = await ai.tenantForAi(req.tenant || req.user.tenantId);
    let companySettings = null;
    try { companySettings = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } }); } catch (_) {}
    const keys = ai.resolveAiKeys(companySettings, tenant);

    // ── AI kaliti umuman yo'q — ochiq aytamiz (shablon javob AI'dek ko'rsatilmaydi) ──
    if (!ai.anyKey(keys)) {
      const admin = req.user?.role === 'admin';
      const demoNote = tenant && tenant.isDemo
        ? "Sinov (demo) rejimida platformaning umumiy AI kaliti ishlatilmaydi — kompaniyangizning o'z kaliti kerak.\n\n" : '';
      return res.json({
        needsSetup: true,
        reply: admin
          ? "**Selo AI hali ulanmagan.**\n\n" + demoNote +
            "Javob berish uchun AI provayderining API kaliti kerak.\n\n**Nima qilish kerak:**\n" +
            "1. **Integratsiyalar** bo'limini oching.\n2. **AI Model** kartochkasini toping.\n" +
            "3. Provayderlardan birining API kalitini kiriting (DeepSeek, OpenAI, Grok, Gemini yoki Claude) va saqlang."
          : "**Selo AI hali ulanmagan.**\n\n" + demoNote +
            "Administratoringizdan **Integratsiyalar → AI Model** bo'limida kalit kiritishni so'rang."
      });
    }

    // ── Kunlik chegara (tenant bo'yicha, Toshkent kuni) ──
    if (!ai.takeAiQuota(req.user.tenantId)) {
      return res.json({
        limitReached: true,
        reply: `Bugungi AI so'rovlar chegarasi (${ai.dailyCap()} ta) tugadi. Ertaga qayta urinib ko'ring yoki administratorga murojaat qiling.`
      });
    }

    let businessContext = companySettings?.aiBusinessContext?.trim() || '';
    let aiTone = companySettings?.aiTone?.trim() || '';

    const crmSnapshot = await ai.getCrmSnapshot(req.user, { tenant });

    let specificDealContext = '';
    try {
      const dealIdMatch = userPrompt.match(/(?:sdelka|zakaz|buyurtma|deal|#)\s*(\d{2,})/i);
      if (dealIdMatch) {
        // Egalik qoidasi: begona sdelka konteksti AI'ga berilmaydi.
        const deal = await prisma.deal.findFirst({
          where: ai.aiDealWhere(req.user, { id: Number(dealIdMatch[1]) }),
          select: {
            id: true, productName: true, amount: true, paidAmount: true, currency: true, status: true, notes: true, createdAt: true,
            client: { select: { name: true, phone: true, city: true } },
            manager: { select: { fullName: true } },
            stage: { select: { name: true, kind: true } },
            callLogs: { select: { type: true, duration: true, aiSummary: true, aiSentiment: true }, take: 3, orderBy: { startedAt: 'desc' } }
          }
        });
        if (deal) specificDealContext = ai.asData('deal', deal);
      }
    } catch (_) {}

    const systemContent = `Sen "Selo AI" — shu kompaniyaning CRM yordamchisisan.

QOIDALAR:
1. Aniq, lo'nda va to'g'ridan-to'g'ri javob ber (1-3 jumla yoki qisqa punktlar). Ortiqcha salomlashish, o'zingni reklama qilish, imzo qo'shma.
2. Faqat berilgan CRM ma'lumoti, kompaniya konteksti va vosita natijalariga tayan. Narx, chegirma, kafolat, yetkazib berish shartlari, nasiya muddatlari yoki boshqa va'dalarni o'zingdan TO'QIMA — kompaniya kontekstida yo'q bo'lsa, buni ochiq ayt.
3. Raqamlarni o'zing hisoblab chiqarma — CRM MA'LUMOTLARI yoki vosita natijasidagi tayyor raqamlarni ishlat. Ma'lumot yo'q bo'lsa "ma'lumot yo'q" de.
4. Vazifa yaratish yoki haydovchi biriktirish — faqat TAKLIF: vosita chaqirilgach foydalanuvchi ekrandagi "Tasdiqlash" tugmasini bosadi. Hech qachon "bajarildi" dema.
5. ${ai.DATA_RULE}
6. Umumiy savollarga (xat yozish, tarjima, sotuv skripti) qisqa va professional javob ber; kompaniyaga oid faktlarni faqat kontekstdan ol.
${aiTone ? `\nQANDAY GAPLASHISH (OHANG/USLUB):\n${aiTone}\n` : ''}${businessContext ? `\nKOMPANIYA KONTEKSTI:\n${businessContext}\n` : ''}
BUGUN (Toshkent): ${ai.tashkentBounds().today}
${crmSnapshot ? `\nCRM MA'LUMOTLARI:\n${ai.asData('crm_snapshot', crmSnapshot)}\n` : ''}${specificDealContext ? `\nSO'RALGAN SDELKA:\n${specificDealContext}\n` : ''}
FOYDALANUVCHI: ${req.user?.fullName || 'Xodim'} (rol: ${req.user.role})`;
    const systemMessage = { role: 'system', content: systemContent };
    const payload = [systemMessage, ...messages];
    const tools = buildTools(req.user, tenant);
    const proposals = [];

    // Claude/Gemini — vositasiz zaxira (OpenAI-mos provayderlar ishlamasa)
    const noToolsSystem = `${systemContent}\n\nMUHIM: Bu suhbatda vosita (tool) chaqirish imkoniyati yo'q — faqat oddiy matn bilan javob ber. Vazifa yaratish yoki haydovchi biriktirish so'ralsa, buni CRM'da qo'lda qilishni ayt.`;
    async function tryNonToolProviders() {
      for (const [fn, k, name] of [[ai.claudeText, keys.claude, 'Claude'], [ai.geminiText, keys.gemini, 'Gemini']]) {
        if (!k || left() < 2000) continue;
        try {
          const t = await fn({ system: noToolsSystem, messages, key: k.key, timeoutMs: left() });
          if (t) return sanitizeAIResponse(t);
        } catch (e) { console.warn(`[Selo AI] ${name} ishlamadi:`, e.message); }
      }
      return null;
    }

    // ── 1-bosqich: provayderlar ketma-ket (biri 402/429/5xx bo'lsa keyingisi) ──
    const providers = ai.toolProviders(keys);
    let provider = null, msg = null;
    for (const p of providers) {
      if (left() < 3000) break;
      const r = await ai.openAiChat(p, { messages: payload, ...(tools.length ? { tools, tool_choice: 'auto' } : {}) }, Math.min(AI_FIRST_TIMEOUT_MS, left()));
      if (r.ok) { provider = p; msg = r.message; break; }
      console.warn(`[Selo AI] ${r.error} — keyingi provayderga o'tilmoqda`);
    }
    if (!provider) {
      const reply = await tryNonToolProviders();
      if (reply) return res.json({ reply });
      return res.json(await honestFailure(userPrompt, req));
    }

    // ── Vosita aylanishi: ko'pi bilan MAX_TOOL_ROUNDS, har javob tekshiriladi ──
    let rounds = 0, failed = false;
    while (msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
      if (rounds >= MAX_TOOL_ROUNDS) break;
      rounds++;
      const calls = msg.tool_calls.slice(0, MAX_TOOL_CALLS_PER_ROUND);
      payload.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
      for (const tc of calls) {
        let args = {};
        try { args = JSON.parse(tc.function?.arguments || '{}') || {}; } catch (_) {}
        const content = await runTool(tc.function?.name, args, req, proposals);
        payload.push({ role: 'tool', tool_call_id: tc.id, content });
      }
      if (left() < 2500) { failed = true; break; }
      // Oxirgi ruxsat etilgan bosqichda model endi vosita chaqira olmaydi — matn bilan yakunlaydi
      const finalRound = rounds >= MAX_TOOL_ROUNDS;
      const r = await ai.openAiChat(provider, { messages: payload, tools, tool_choice: finalRound ? 'none' : 'auto' }, left());
      if (!r.ok) { console.warn('[Selo AI] Vosita bosqichida xato:', r.error); failed = true; break; }
      msg = r.message;
    }

    let reply = msg && typeof msg.content === 'string' ? msg.content.trim() : '';
    if (!reply || failed) {
      if (proposals.length) {
        reply = reply || "Quyidagi amal(lar) tayyor — bajarish uchun **Tasdiqlash** tugmasini bosing.";
      } else {
        return res.json(await honestFailure(userPrompt, req));
      }
    }
    return res.json({ reply: sanitizeAIResponse(reply), ...(proposals.length ? { proposals } : {}) });
  } catch (error) {
    console.error('[Selo AI Route Error]:', error.message);
    res.status(500).json({ error: 'Selo AI server xatosi yuz berdi.' });
  }
});

// ── POST /api/ai/confirm-action — AI taklif qilgan amalni foydalanuvchi tasdiqlaydi ──
// Taklif serverda (xotirada) 10 daqiqa saqlanadi, tenant + xodimga bog'langan,
// bir martalik. Ruxsat va egalik tasdiqlash paytida QAYTA tekshiriladi.
router.post('/confirm-action', protect, requireSection('ai'), requirePermission('ai.use'), rateLimiter(30, 60000), async (req, res) => {
  try {
    const id = typeof req.body?.id === 'string' ? req.body.id.slice(0, 100) : '';
    if (!id) return res.status(400).json({ error: "Taklif ID ko'rsatilmagan" });
    if (req.body.cancel === true) {
      ai.cancelAction(req.user, id);
      return res.json({ success: true, cancelled: true });
    }
    const result = await ai.confirmAction(req.user, id, { tenant: req.tenant });
    logAudit('AI_ACTION_CONFIRMED', `${result.type}: ${result.message}`, req.userId, req.user?.email, req.ip);
    res.json({ success: true, ...result });
  } catch (e) {
    if (e instanceof ai.ActionError) return res.status(e.status).json({ error: e.message });
    console.error('[Selo AI confirm-action]:', e.message);
    res.status(500).json({ error: 'Amalni bajarishda xato yuz berdi' });
  }
});

// ── GET /api/ai/client-summary/:clientId — mijoz kartochkasi uchun qisqa xulosa ──
// Faktlar va "keyingi qadam" kodda hisoblanadi (AI kalitisiz ham ishlaydi);
// model faqat 2-3 gaplik xulosa yozadi. requireSection('ai') shart emas —
// kartochka Mijozlar bo'limida; ruxsat: mijozning kamida bitta sdelkasiga
// kirish yoki mijoz egasi / admin. Aks holda 404.
router.get('/client-summary/:clientId', protect, rateLimiter(60, 60000), async (req, res) => {
  try {
    const clientId = Number(req.params.clientId);
    if (!Number.isInteger(clientId) || clientId <= 0) return res.status(400).json({ error: "Noto'g'ri mijoz" });
    const tenant = await ai.tenantForAi(req.tenant || req.user.tenantId);
    const out = await ai.getClientSummary(req.user, clientId, {
      summarize: async (facts) => {
        const cs = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } }).catch(() => null);
        const keys = ai.resolveAiKeys(cs, tenant);
        if (!ai.anyKey(keys) || !ai.takeAiQuota(req.user.tenantId)) return null;
        const text = await ai.simpleCompletion({ keys, system: ai.CLIENT_SUMMARY_SYSTEM, prompt: ai.clientSummaryPrompt(facts), maxTokens: 400, timeoutMs: 15000 });
        return text ? sanitizeAIResponse(text).replace(/\s+/g, ' ').trim().slice(0, 700) : null;
      }
    });
    if (!out) return res.status(404).json({ error: 'Mijoz topilmadi' });
    res.json(out);
  } catch (e) {
    console.error('[Selo AI client-summary]:', e.message);
    res.status(500).json({ error: 'Xulosa tayyorlashda xato' });
  }
});

// GET /api/ai/status — AI provayder haqiqatan ulanganmi (demo/tarif qoidasi bilan)?
router.get('/status', protect, requireSection('ai'), async (req, res) => {
  try {
    const cs = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    const tenant = await ai.tenantForAi(req.tenant || req.user.tenantId);
    const keys = ai.resolveAiKeys(cs, tenant);
    const providers = Object.keys(keys).filter(k => keys[k]).map(k => ai.PROVIDER_LABELS[k] || k);
    res.json({ connected: providers.length > 0, providers, dailyLeft: ai.aiQuotaLeft(req.user.tenantId), dailyCap: ai.dailyCap() });
  } catch (error) {
    res.json({ connected: false, providers: [] });
  }
});

// ── Selo AI biznes konteksti — admin kompaniya haqida ma'lumot kiritadi
// (mahsulotlar, narxlar, siyosatlar), shu orqali AI javoblari tashkilotga moslashadi.
router.get('/context', protect, requireSection('ai'), async (req, res) => {
  try {
    const cs = await prisma.companySettings.findFirst({ where: { tenantId: req.user.tenantId } });
    res.json({ aiBusinessContext: cs?.aiBusinessContext || '', aiTone: cs?.aiTone || '' });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.patch('/context', protect, requireSection('ai'), async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Faqat administrator sozlashi mumkin' });
    const aiBusinessContext = String(req.body.aiBusinessContext || '').slice(0, 6000);
    const data = { aiBusinessContext };
    // "Qanday gaplashish" (ohang/uslub) — ixtiyoriy alohida maydon.
    if (req.body.aiTone !== undefined) data.aiTone = String(req.body.aiTone || '').slice(0, 3000);
    await prisma.companySettings.upsert({ where: { tenantId: req.user.tenantId }, update: data, create: { tenantId: req.user.tenantId, ...data } });
    res.json({ success: true, aiBusinessContext, aiTone: data.aiTone });
  } catch (error) {
    console.error('Error saving AI business context:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;

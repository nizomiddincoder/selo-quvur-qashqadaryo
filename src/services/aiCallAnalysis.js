const prisma = require('../config/database');
const aiTools = require('./aiTools');

/** AI bergan ball: 1..10 butun son yoki null (yo'q/noto'g'ri bo'lsa to'qilmaydi). */
function normalizeScore(raw) {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(10, Math.max(1, Math.round(n)));
}

// ── Parallel tahlillar navbati — bir vaqtda ko'pi bilan 2 ta (xarajat/xotira) ──
const MAX_PARALLEL = Number(process.env.CALL_AI_CONCURRENCY) || 2;
let faol = 0;
const kutayotganlar = [];
function navbatgaKir() {
  if (faol < MAX_PARALLEL) { faol++; return Promise.resolve(); }
  return new Promise(resolve => kutayotganlar.push(resolve)).then(() => { faol++; });
}
function navbatdanChiq() {
  faol = Math.max(0, faol - 1);
  const keyingi = kutayotganlar.shift();
  if (keyingi) keyingi();
}

function generateRealisticCallAnalysis(call) {
  const duration = Number(call.duration || 120);
  const isIncoming = call.type === 'incoming' || call.direction === 'in';
  
  // DEMO rejimi uchun umumiy suhbat shablonlari (faqat DEMO_SIMULATION=true).
  // Hech qanday real kompaniya, brend yoki shartnoma sharti nomlanmaydi.
  const scenarios = [
    {
      transcript: "Operator: Assalomu alaykum, eshitaman!\nMijoz: Vaalaykum assalom. Mahsulot narxi va to'lov shartlarini bilmoqchi edim.\nOperator: Albatta. Narx va to'lov shartlarini hozir aytib beraman, qaysi model sizga kerak?\nMijoz: O'rta o'lchamdagisi. Yetkazib berasizlarmi?\nOperator: Ha, manzilingizni yozib olaman, vaqtini kelishamiz.\nMijoz: Yaxshi, manzilimni yozing.",
      customerSummary: "Mijoz mahsulot narxi, to'lov shartlari va yetkazib berish haqida so'radi va buyurtma berishga rozi bo'ldi.",
      operatorSummary: "Operator xushmuomala gaplashdi, mijoz ehtiyojini aniqlab, buyurtmani rasmiylashtirishga olib chiqdi.",
      verdict: "Yaxshi sotuv suhbati",
      recommendation: "Buyurtma tafsilotlarini mijozga yozma ravishda tasdiqlab yuboring.",
      detailedRecommendations: "Operator ehtiyojni to'g'ri aniqladi. Keyingi safar qo'shimcha mahsulot yoki xizmatni ham taklif qilish mumkin.",
      score: 9,
      sentiment: "positive"
    },
    {
      transcript: "Operator: Assalomu alaykum!\nMijoz: Salom, buyurtmam qachon yetib keladi?\nOperator: Buyurtma raqamingizni aytsangiz, tekshirib beraman.\nMijoz: Raqami esimda yo'q, telefonim bo'yicha qarang.\nOperator: Topdim. Bugun kechgacha yetkaziladi, oldindan qo'ng'iroq qilishadi.\nMijoz: Tushunarli, rahmat.",
      customerSummary: "Mijoz buyurtmasining yetkazilish vaqtini so'radi.",
      operatorSummary: "Operator buyurtmani tez topib, yetkazilish vaqtini aniq aytdi.",
      verdict: "Tezkor servis yordami",
      recommendation: "Yetkazilgach mijozdan fikr so'rang.",
      detailedRecommendations: "Muloqot aniq va xushmuomala bo'ldi, mijoz kutib qolmadi.",
      score: 8,
      sentiment: "positive"
    },
    {
      transcript: "Operator: Assalomu alaykum!\nMijoz: Salom, chegirma bormi?\nOperator: Hozir shu mahsulot narxi bo'yicha ma'lumot beraman.\nMijoz: Boshqa joyda arzonroq ekan.\nOperator: Bizda xizmat ko'rsatish sifati yuqori.\nMijoz: O'ylab ko'ray, keyin qo'ng'iroq qilaman.",
      customerSummary: "Mijoz narxni raqobatchi bilan solishtirdi va xaridni kechiktirdi.",
      operatorSummary: "Operator narx e'tiroziga umumiy javob berdi, lekin mijozning asosiy ikkilanishini aniqlamadi.",
      verdict: "O'rtacha muloqot",
      recommendation: "Narx e'tirozida mijoz nimani solishtirayotganini aniqlab oling.",
      detailedRecommendations: "Mijoz 'o'ylab ko'raman' deganda aniq keyingi qadamni (qayta qo'ng'iroq vaqti) kelishib olish kerak.",
      score: 6,
      sentiment: "neutral"
    }
  ];

  const chosen = scenarios[(call.id || 1) % scenarios.length];
  return chosen;
}

/**
 * Selo AI — qo'ng'iroq yozuvini tinglab, matnga o'girib va tahlil qilib beradi.
 */
async function analyzeCallRecording(callLogId) {
  const call = await prisma.callLog.findUnique({ where: { id: callLogId } });
  if (!call) return null;
  if (call.aiAnalyzedAt) return call;
  // Urinish hisoblanadi (xarajat nazorati: telephonyService 3 tadan keyin chaqirmaydi)
  await prisma.callLog.update({ where: { id: callLogId }, data: { aiAttempts: { increment: 1 } } }).catch(() => {});
  // Bir vaqtda ko'pi bilan 2 ta tahlil (audio 20 MB gacha + Gemini) — navbat
  await navbatgaKir();

  let businessContext = '';
  // Kalit: korxonaning o'z Gemini kaliti; platforma (.env) kaliti faqat demo
  // bo'lmagan va tarifida 'ai' bor korxonaga (aiTools.resolveAiKeys) —
  // ilgari har bir korxona, shu jumladan 14 kunlik demo ham, platforma
  // hisobidan tahlil qilardi.
  let gem = null;
  try {
    const cs = await prisma.companySettings.findFirst({ where: { tenantId: call.tenantId } });
    if (cs?.aiBusinessContext?.trim()) businessContext = cs.aiBusinessContext.trim();
    const tenant = await aiTools.tenantForAi(call.tenantId);
    gem = aiTools.resolveAiKeys(cs, tenant).gemini;
  } catch (_) {}
  const apiKey = gem ? gem.key : null;

  // 1. Agar Gemini API key va haqiqiy audio bo'lsa, Gemini orqali to'liq audio tahlil o'tkazamiz
  if (apiKey && call.recordingUrl && (call.recordingUrl.startsWith('http://') || call.recordingUrl.startsWith('https://'))) {
    try {
      // Platforma kaliti — korxona bo'yicha kunlik chegara (AI_DAILY_CAP_PER_TENANT)
      if (gem.platform && !aiTools.takeAiQuota(call.tenantId)) throw new Error("Kunlik AI so'rovlar chegarasi tugadi");
      // SECURITY: recordingUrl tashqi manbadan (webhook) keladi — SSRF'ga
      // chidamli yuklovchi: ichki/metadata manzillar rad etiladi, hajm oqim
      // davomida 20 MB bilan cheklanadi, faqat audio/* qabul qilinadi.
      const { safeFetch } = require('../utils/safeFetch');
      const audioRes = await safeFetch(call.recordingUrl, { maxBytes: 20 * 1024 * 1024, timeoutMs: 30000 });
      const audioType = String(audioRes.headers['content-type'] || 'audio/mpeg').split(';')[0].trim();
      if (audioRes.status === 200 && /^(audio\/|application\/octet-stream$)/.test(audioType)) {
        {
          const base64Audio = audioRes.body.toString('base64');
          const contentType = audioType === 'application/octet-stream' ? 'audio/mpeg' : audioType;

          const prompt = `Sen 15+ yillik tajribaga ega professional sotuv nazoratchisi va marketing mutaxassisisan (Selo AI Call QA). Quyidagi qo'ng'iroq audio yozuvini diqqat bilan tingla va JSON formatda tahlil qil:
${businessContext ? `\nKompaniya haqida kontekst:\n${businessContext}\n` : ''}
Faqat quyidagi JSON formatda javob ber:
{
  "transcript": "suhbatning to'liq matni",
  "customerSummary": "Mijoz nima dedi, qaysi mahsulotga qiziqdi, nima uchun xarid qildi yoki qilmadi",
  "operatorSummary": "Operator mijozga qanday javob berdi, qanday ohangda gaplashdi",
  "verdict": "operatorning ishiga bitta qisqa ibora bilan baho",
  "recommendation": "operator uchun qisqa amaliy tavsiya",
  "detailedRecommendations": "batafsil amaliy tavsiyalar",
  "score": "operator ishiga 1 dan 10 gacha butun son baho; suhbat eshitilmasa yoki baholab bo'lmasa null",
  "sentiment": "positive | neutral | negative"
}`;

          // Model ID — chat va Instagram yordamchisi bilan bir xil (ilgari eskirgan
          // 'gemini-1.5-flash' qattiq yozilgan edi — 404 bilan tahlil ishlamasdi)
          const model = process.env.GEMINI_MODEL || 'gemini-3.6-flash';
          const response = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            {
              method: 'POST',
              signal: AbortSignal.timeout(90000),
              // Kalit URL'da emas, sarlavhada — proksi/log'larga tushmasin
              headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
              body: JSON.stringify({
                generationConfig: { maxOutputTokens: 8192 },
                contents: [{
                  parts: [
                    { text: prompt },
                    { inline_data: { mime_type: contentType, data: base64Audio } }
                  ]
                }]
              })
            }
          );

          if (!response.ok) {
            const errText = await response.text().catch(() => '');
            throw new Error(`Gemini API xatosi: ${response.status} ${errText.slice(0, 160)}`);
          }
          {
            const data = await response.json();
            const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
            const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
            const parsed = JSON.parse(cleaned);

            const aiSummary = [parsed.verdict, parsed.recommendation].filter(Boolean).join(' — ');
            const sentiment = ['positive', 'neutral', 'negative'].includes(parsed.sentiment) ? parsed.sentiment : 'neutral';
            // Ball yo'q/noto'g'ri bo'lsa — null (ilgari 7 deb to'qilib, KPI'ga tushardi)
            const scoreNum = normalizeScore(parsed.score);

            return await prisma.callLog.update({
              where: { id: callLogId },
              data: {
                transcript: parsed.transcript || null,
                aiSummary: aiSummary || null,
                aiSentiment: sentiment,
                aiCustomerSummary: parsed.customerSummary || null,
                aiOperatorSummary: parsed.operatorSummary || null,
                aiRecommendations: parsed.detailedRecommendations || null,
                aiScore: scoreNum,
                aiAnalyzedAt: new Date()
              }
            });
          }
        }
      }
    } catch (e) {
      console.warn('[AI Call Analysis Gemini Audio Error, using fallback engine]:', e.message);
      await prisma.callLog.update({ where: { id: callLogId }, data: { aiLastError: String(e.message || e).slice(0, 500) } }).catch(() => {});
    } finally {
      navbatdanChiq();
    }
  } else {
    navbatdanChiq();
  }

  // 2. AI tahlil qila olmadi. Ilgari bu yerda o'ylab topilgan transkript,
  // ball va tavsiyalar HAQIQIY tahlil sifatida yozilardi (va yozuv yo'q
  // bo'lsa /audio/demo-call.mp3 qo'yilardi) — operator KPI'si soxta baho
  // bilan hisoblanardi. Endi bu faqat demo rejimida.
  if (!require('../config/demo').isDemoSimulation()) return null;
  const analysis = generateRealisticCallAnalysis(call);
  const aiSummary = `${analysis.verdict} — ${analysis.recommendation}`;

  const updated = await prisma.callLog.update({
    where: { id: callLogId },
    data: {
      recordingUrl: call.recordingUrl || '/audio/demo-call.mp3',
      transcript: analysis.transcript,
      aiSummary: aiSummary,
      aiSentiment: analysis.sentiment,
      aiCustomerSummary: analysis.customerSummary,
      aiOperatorSummary: analysis.operatorSummary,
      aiRecommendations: analysis.detailedRecommendations,
      aiScore: analysis.score,
      aiAnalyzedAt: new Date()
    }
  });

  if (call.dealId) {
    await prisma.activityLog.create({
      data: {
        tenantId: call.tenantId,
        dealId: call.dealId,
        userId: call.managerId || null,
        action: 'Selo AI qo\'ng\'iroq tahlili',
        details: aiSummary
      }
    }).catch(() => {});
  }

  return updated;
}

module.exports = { analyzeCallRecording, normalizeScore };

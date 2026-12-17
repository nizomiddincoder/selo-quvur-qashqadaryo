const prisma = require('../../config/database');
const TelephonyService = require('./telephonyService');

// Moizvonki (Android telefonlar orqali qo'ng'iroqlarni yozib oluvchi
// xizmat) webhook yubormaydi — o'zining API'si orqali so'rab (poll)
// turishni talab qiladi. Rasmiy hujjat: https://www.moizvonki.ru/guide/api/
//
// Autentifikatsiya: har bir so'rovda `user_name` (hisobga kirish emaili)
// va `api_key` (Moizvonki panelida Sozlamalar → Integratsiya) kerak.
// Har bir tashkilot (tenant) o'zining Moizvonki hisobini ulashi mumkin —
// shuning uchun bu ma'lumotlar CompanySettings'da tenant bo'yicha saqlanadi.

async function fetchNewCalls(settings) {
  const { moizvonkiSubdomain: subdomain, moizvonkiApiKey: apiKey, moizvonkiUserName: userName, moizvonkiLastCallId: lastCallId } = settings;
  // SECURITY: eski (tekshiruvsiz saqlangan) qiymat ham hostni almashtirmasin
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(String(subdomain || ''))) {
    throw new Error("Moizvonki subdomeni noto'g'ri");
  }
  const body = {
    action: 'calls.list',
    api_key: apiKey,
    user_name: userName,
    max_results: 50,
    // `supervised: 1` bo'lmasa API faqat shu hisobning o'zi (login egasi)
    // qilgan qo'ng'iroqlarni qaytaradi — xodimlar (masalan Android
    // ilovasidan qo'ng'iroq qiladigan sotuvchilar) qo'ng'iroqlari ko'rinmay
    // qoladi. Butun tashkilotning barcha qo'ng'iroqlarini olish uchun kerak.
    supervised: 1
  };
  if (settings._fromDate) {
    body.from_date = settings._fromDate;   // yozuvlarni qayta tekshirish oynasi
  } else if (lastCallId) {
    body.from_id = lastCallId;
  } else {
    // Birinchi marta ulanganda — faqat oxirgi 24 soatlik qo'ng'iroqlarni
    // olamiz (butun tarixni bir zumda yuklab, eski qo'ng'iroqlarni
    // "yangi" deb AI tahlilini ishga tushirib yubormaslik uchun).
    body.from_date = Math.floor(Date.now() / 1000) - 24 * 60 * 60;
  }

  const response = await fetch(`https://${subdomain}.moizvonki.ru/api/v1/calls`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    // Timeout — ilgari yo'q edi: host osilsa so'rovchi (va Sozlamalardagi
    // "Saqlash") daqiqalab osilib qolardi
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Moizvonki API xatosi: ${response.status} ${text.slice(0, 200)}`);
  }
  return response.json();
}

// Moizvonki'ning call record'ini bizning umumiy normalized formatga o'giradi
// — TelephonyService.ingestNormalizedCall webhook orqali kelgan yoki
// so'rab olingan qo'ng'iroqni bir xil ko'radi (matching, dealId bog'lash,
// AI tahlil — hammasi bitta yo'l).
function normalizeMoizvonkiCall(call) {
  const isIncoming = call.direction === 0;
  return {
    callId: `moizvonki_${call.db_call_id}`,
    event: call.answered ? 'completed' : 'missed',
    direction: isIncoming ? 'incoming' : 'outgoing',
    fromNumber: isIncoming ? call.client_number : call.src_number,
    toNumber: isIncoming ? call.src_number : call.client_number,
    duration: Number(call.duration) || 0,
    status: call.answered ? 'answered' : 'missed',
    recordingUrl: call.recording || null,
    notes: null,
    // `supervised: 1` bilan Moizvonki har bir qo'ng'iroqda qaysi xodim
    // (uning Moizvonki login emaili) qabul qilgani/qilganini beradi —
    // buni tenant'ning User.moizvonkiAccount maydoni bilan solishtirib,
    // qo'ng'iroqni to'g'ri operatorga biriktiramiz (SIP-extension bo'yicha
    // taxmin qilishdan ancha ishonchli, ayniqsa Android orqali qo'ng'iroq
    // qiladigan operatorlarda SIP extension umuman bo'lmaydi).
    operatorAccount: call.user_account || null,
    startedAt: call.start_time ? new Date(call.start_time * 1000) : new Date(),
    answeredAt: call.answer_time ? new Date(call.answer_time * 1000) : null,
    endedAt: call.end_time ? new Date(call.end_time * 1000) : null
  };
}

// tenant obyekti bilan chaqiriladi ({id}). Har doim natija haqida aniq
// ma'lumot qaytaradi ({ok, count, error}) — shunda Integratsiya sahifasidagi
// "Saqlash" tugmasi darhol haqiqiy natijani ko'rsatishi mumkin (masalan
// "0 ta qo'ng'iroq topildi" — Moizvonki hisobida hali sinxronlangan
// qo'ng'iroq yo'qligini bildiradi), shunchaki "saqlandi" deb aldamaydi.
// Har tenant uchun bir vaqtda faqat BITTA so'rov (Sozlamalardagi "Saqlash"
// va fon so'rovchi ustma-ust tushmasin — ikkalasi bir xil qo'ng'iroqlarni
// olib, keyin kichik kursorni qayta yozardi).
const inFlight = new Set();

async function pollTenant(tenant) {
  if (inFlight.has(tenant.id)) return { ok: true, count: 0, skipped: 'busy' };
  inFlight.add(tenant.id);
  try {
    const settings = await prisma.companySettings.findFirst({ where: { tenantId: tenant.id } });
    if (!settings?.moizvonkiSubdomain || !settings?.moizvonkiApiKey || !settings?.moizvonkiUserName) {
      return { ok: false, error: 'Moizvonki ulanmagan' };
    }

    const data = await fetchNewCalls(settings);
    const calls = data?.results || [];

    // Yozuv (audio) qo'ng'iroq tugagach kechroq yuklanadi — faqat from_id
    // bo'yicha so'ralsa, u hech qachon olinmasdi. Oxirgi 2 soatlik
    // qo'ng'iroqlarni ham qayta so'rab, yozuvi kelganlarini yangilaymiz
    // (upsert recordingUrl'ni to'ldiradi, AI tahlil shunda ishga tushadi).
    let recent = [];
    if (settings.moizvonkiLastCallId) {
      try {
        const r = await fetchNewCalls({ ...settings, moizvonkiLastCallId: null, _fromDate: Math.floor(Date.now() / 1000) - 2 * 3600 });
        recent = (r?.results || []).filter(c => c.recording);
      } catch (_) { /* yozuvlarni keyinroq olamiz */ }
    }
    const seen = new Set(calls.map(c => c.db_call_id));
    const all = calls.concat(recent.filter(c => !seen.has(c.db_call_id)));
    if (all.length === 0) return { ok: true, count: 0 };

    let maxCallId = settings.moizvonkiLastCallId ? BigInt(settings.moizvonkiLastCallId) : 0n;
    for (const call of all) {
      const normalized = normalizeMoizvonkiCall(call);
      await TelephonyService.ingestNormalizedCall(normalized, tenant.id, 'moizvonki', global._seloBroadcast || null);
      if (call.db_call_id && BigInt(call.db_call_id) > maxCallId) maxCallId = BigInt(call.db_call_id);
    }

    // Kursor faqat OLDINGA (monoton): parallel/kechikkan so'rov uni kichraytira olmaydi
    const fresh = await prisma.companySettings.findFirst({ where: { id: settings.id }, select: { moizvonkiLastCallId: true } });
    const current = fresh?.moizvonkiLastCallId ? BigInt(fresh.moizvonkiLastCallId) : 0n;
    if (maxCallId > current) {
      await prisma.companySettings.update({ where: { id: settings.id }, data: { moizvonkiLastCallId: maxCallId.toString() } });
    }
    console.log(`[Moizvonki Poller] Tenant ${tenant.id}: ${calls.length} ta yangi qo'ng'iroq qayta ishlandi.`);
    return { ok: true, count: calls.length };
  } catch (e) {
    console.error(`[Moizvonki Poller] Tenant ${tenant.id} uchun xato:`, e.message);
    return { ok: false, error: e.message };
  } finally {
    inFlight.delete(tenant.id);
  }
}

let pollingAll = false;
async function pollAllTenants() {
  if (pollingAll) return; // oldingi aylanish hali tugamagan — ustma-ust tushmaymiz
  pollingAll = true;
  try {
    const tenantsWithMoizvonki = await prisma.companySettings.findMany({
      where: { moizvonkiSubdomain: { not: null }, moizvonkiApiKey: { not: null } },
      select: { tenantId: true }
    });
    for (const { tenantId } of tenantsWithMoizvonki) {
      await pollTenant({ id: tenantId });
    }
  } finally {
    pollingAll = false;
  }
}

let pollInterval = null;
function startMoizvonkiPolling(broadcast, intervalMs = 60 * 1000) {
  global._seloBroadcast = broadcast;
  if (pollInterval) return;
  pollInterval = setInterval(() => {
    pollAllTenants().catch(e => console.error('[Moizvonki Poller] Umumiy xato:', e.message));
  }, intervalMs);
  pollInterval.unref();
  // Darhol birinchi marta ham ishga tushiramiz, 1 daqiqa kutmasdan.
  pollAllTenants().catch(e => console.error('[Moizvonki Poller] Umumiy xato:', e.message));
}

function stopMoizvonkiPolling() {
  if (pollInterval) { clearInterval(pollInterval); pollInterval = null; }
}

module.exports = { startMoizvonkiPolling, stopMoizvonkiPolling, pollTenant, fetchNewCalls, normalizeMoizvonkiCall };

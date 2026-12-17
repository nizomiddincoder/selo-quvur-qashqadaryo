/**
 * O'ZBEKISTONDA KENG TARQALGAN IP-TELEFONIYA ADAPTERLARI
 * ═══════════════════════════════════════════════════════════════
 * Har bir provayder uchun ikki narsa kerak:
 *   1) normalizeWebhookPayload — ATS yuborgan xabarni CRM tushunadigan
 *      yagona shaklga keltirish (har bir provayderda maydon nomlari boshqacha);
 *   2) initiateCall — CRM'dan "Qo'ng'iroq qilish" bosilganda ATS'ning
 *      haqiqiy API'siga murojaat qilish (click-to-call).
 *
 * MUHIM: sozlamalar konstruktorda beriladi (har bir korxonaning o'ziniki),
 * global env o'zgaruvchilardan olinmaydi.
 */

const crypto = require('crypto');
const BaseTelephonyAdapter = require('../baseAdapter');

/** Telefon raqamini faqat raqamlar holiga keltirish. */
function raqam(v) {
  return String(v || '').replace(/[^\d+]/g, '');
}

/** Umumiy: qo'ng'iroq holatini davomiylik va hodisa nomidan aniqlash. */
function holat(hodisa, davomiylik) {
  const h = String(hodisa || '').toLowerCase();
  if (h.includes('miss') || h.includes('noanswer') || h.includes('no_answer')) return 'missed';
  if (h.includes('busy')) return 'missed';
  if (h.includes('fail') || h.includes('error')) return 'failed';
  return Number(davomiylik) > 0 ? 'answered' : 'missed';
}

/** Vaqt chegarasi bilan so'rov — ATS javob bermay qolsa CRM osilib qolmasin. */
async function sorov(url, opts = {}, msVaqt = 12000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), msVaqt);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const matn = await r.text();
    let json = null; try { json = JSON.parse(matn); } catch (e) {}
    return { ok: r.ok, status: r.status, json, matn };
  } catch (e) {
    return { ok: false, status: 0, json: null, matn: e.name === 'AbortError' ? 'ATS javob bermadi (vaqt tugadi)' : e.message };
  } finally { clearTimeout(t); }
}

// ═══════════════════════════════════════════════════════════════
// ONLINEPBX
// ═══════════════════════════════════════════════════════════════
class OnlinePbxAdapter extends BaseTelephonyAdapter {
  constructor(sozlama = {}) { super('onlinepbx'); this.s = sozlama; }

  normalizeWebhookPayload(b = {}) {
    const dav = parseInt(b.duration || b.talk_time || b.billsec || 0) || 0;
    const yonalish = String(b.direction || b.call_type || 'in').toLowerCase().startsWith('out') ? 'outgoing' : 'incoming';
    const st = holat(b.event || b.type || b.status, dav);
    return {
      callId: String(b.call_id || b.uuid || b.callid || `onlinepbx_${Date.now()}`),
      event: st === 'missed' ? 'missed' : 'completed',
      direction: yonalish,
      fromNumber: raqam(b.from_number || b.caller || b.from || b.src),
      toNumber: raqam(b.to_number || b.callee || b.to || b.dst) || (this.s.telephonyExtension || '101'),
      duration: dav,
      status: st,
      recordingUrl: b.download_url || b.record_link || b.recording || null,
      startedAt: b.start_time ? new Date(Number(b.start_time) * 1000) : new Date(),
      endedAt: new Date(),
      raw: b
    };
  }

  /** OnlinePBX: avval auth.json → key olinadi, keyin command/call.json */
  async initiateCall({ toNumber, fromExtension }) {
    const domen = String(this.s.telephonyDomain || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!domen || !this.s.telephonyApiKey || !this.s.telephonyApiSecret) {
      return { success: false, xato: 'OnlinePBX sozlamalari to\'liq emas (domen, kalitlar)' };
    }
    const auth = await sorov(`https://api2.onlinepbx.ru/${domen}/auth.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ auth_key: this.s.telephonyApiKey, auth_secret: this.s.telephonyApiSecret }).toString()
    });
    const kalit = auth.json && (auth.json.data?.key || auth.json.key);
    if (!kalit) return { success: false, xato: 'OnlinePBX avtorizatsiyasi muvaffaqiyatsiz: ' + (auth.matn || '').slice(0, 120) };

    const ichki = fromExtension || this.s.telephonyExtension || '101';
    const r = await sorov(`https://api2.onlinepbx.ru/${domen}/command/call.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'x-pbx-authentication': `${this.s.telephonyApiKey}:${kalit}` },
      body: new URLSearchParams({ from: ichki, to: raqam(toNumber) }).toString()
    });
    if (!r.ok || (r.json && r.json.status === '0')) {
      return { success: false, xato: 'OnlinePBX qo\'ng\'iroqni boshlay olmadi: ' + (r.matn || '').slice(0, 120) };
    }
    return { success: true, callId: (r.json && (r.json.data?.uuid || r.json.uuid)) || `opbx_${Date.now()}`, status: 'dialing', provider: this.name };
  }

  async testUlanish() {
    const domen = String(this.s.telephonyDomain || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
    if (!domen) return { ok: false, xabar: 'Domen kiritilmagan' };
    const auth = await sorov(`https://api2.onlinepbx.ru/${domen}/auth.json`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ auth_key: this.s.telephonyApiKey || '', auth_secret: this.s.telephonyApiSecret || '' }).toString()
    });
    const kalit = auth.json && (auth.json.data?.key || auth.json.key);
    return kalit ? { ok: true, xabar: 'OnlinePBX bilan aloqa o\'rnatildi' }
                 : { ok: false, xabar: 'Avtorizatsiya rad etildi: ' + (auth.matn || '').slice(0, 140) };
  }

  async hangupCall() { return { success: true }; }
}

// ═══════════════════════════════════════════════════════════════
// SIPUNI
// ═══════════════════════════════════════════════════════════════
class SipuniAdapter extends BaseTelephonyAdapter {
  constructor(sozlama = {}) { super('sipuni'); this.s = sozlama; }

  normalizeWebhookPayload(b = {}) {
    const dav = parseInt(b.duration || b.billsec || 0) || 0;
    const yonalish = String(b.type || b.direction || '0') === '1' || String(b.direction || '').startsWith('out') ? 'outgoing' : 'incoming';
    const st = holat(b.status || b.event, dav);
    return {
      callId: String(b.callId || b.call_id || b.id || `sipuni_${Date.now()}`),
      event: st === 'missed' ? 'missed' : 'completed',
      direction: yonalish,
      fromNumber: raqam(b.src_num || b.from || b.caller),
      toNumber: raqam(b.dst_num || b.to || b.callee) || (this.s.telephonyExtension || '101'),
      duration: dav,
      status: st,
      recordingUrl: b.record || b.recordUrl || null,
      startedAt: b.timestamp ? new Date(Number(b.timestamp) * 1000) : new Date(),
      endedAt: new Date(),
      raw: b
    };
  }

  /** Sipuni click-to-call: hash = md5(user+phone+sipnumber+secret) */
  async initiateCall({ toNumber, fromExtension }) {
    const user = String(this.s.telephonyDomain || '').trim();
    const secret = String(this.s.telephonyApiKey || '').trim();
    const ichki = String(fromExtension || this.s.telephonyExtension || '').trim();
    if (!user || !secret || !ichki) return { success: false, xato: 'Sipuni sozlamalari to\'liq emas' };
    const tel = raqam(toNumber);
    const hash = crypto.createHash('md5').update([tel, ichki, user, secret].join('+')).digest('hex');
    const r = await sorov('https://sipuni.com/api/callback/call_number', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ user, phone: tel, sipnumber: ichki, hash }).toString()
    });
    if (!r.ok) return { success: false, xato: 'Sipuni javobi: ' + (r.matn || '').slice(0, 120) };
    return { success: true, callId: `sipuni_${Date.now()}`, status: 'dialing', provider: this.name };
  }

  async testUlanish() {
    if (!this.s.telephonyDomain || !this.s.telephonyApiKey) return { ok: false, xabar: 'Foydalanuvchi ID yoki kalit kiritilmagan' };
    return { ok: true, xabar: 'Sozlamalar saqlandi. Haqiqiy tekshiruv birinchi qo\'ng\'iroqda bo\'ladi.' };
  }
  async hangupCall() { return { success: true }; }
}

// ═══════════════════════════════════════════════════════════════
// ZADARMA
// ═══════════════════════════════════════════════════════════════
class ZadarmaAdapter extends BaseTelephonyAdapter {
  constructor(sozlama = {}) { super('zadarma'); this.s = sozlama; }

  normalizeWebhookPayload(b = {}) {
    const dav = parseInt(b.duration || b.billsec || 0) || 0;
    const hodisa = String(b.event || '').toLowerCase();
    const yonalish = hodisa.includes('out') ? 'outgoing' : 'incoming';
    const st = hodisa.includes('notify_end') || hodisa.includes('end')
      ? (Number(b.disposition === 'answered' ? dav || 1 : dav) > 0 ? 'answered' : 'missed')
      : holat(b.disposition || hodisa, dav);
    return {
      callId: String(b.pbx_call_id || b.call_id || b.internal_id || `zadarma_${Date.now()}`),
      event: st === 'missed' ? 'missed' : 'completed',
      direction: yonalish,
      fromNumber: raqam(b.caller_id || b.from || b.called_did),
      toNumber: raqam(b.destination || b.internal || b.to) || (this.s.telephonyExtension || '100'),
      duration: dav,
      status: st,
      recordingUrl: b.call_id_with_rec || b.recording || null,
      startedAt: b.call_start ? new Date(b.call_start) : new Date(),
      endedAt: new Date(),
      raw: b
    };
  }

  /** Zadarma API: HMAC-SHA1(imza) → base64(md5 asosida) */
  async initiateCall({ toNumber, fromExtension }) {
    const key = String(this.s.telephonyApiKey || '').trim();
    const secret = String(this.s.telephonyApiSecret || '').trim();
    const ichki = String(fromExtension || this.s.telephonyExtension || '').trim();
    if (!key || !secret || !ichki) return { success: false, xato: 'Zadarma sozlamalari to\'liq emas' };
    const yol = '/v1/request/callback/';
    const params = new URLSearchParams({ from: ichki, to: raqam(toNumber) });
    const qator = [...params.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => k + '=' + v).join('&');
    const md5 = crypto.createHash('md5').update(qator).digest('hex');
    const imza = Buffer.from(crypto.createHmac('sha1', secret).update(yol + qator + md5).digest('hex')).toString('base64');
    const r = await sorov('https://api.zadarma.com' + yol + '?' + qator, {
      method: 'GET', headers: { Authorization: key + ':' + imza }
    });
    if (!r.ok || (r.json && r.json.status === 'error')) {
      return { success: false, xato: 'Zadarma: ' + ((r.json && r.json.message) || r.matn || '').slice(0, 120) };
    }
    return { success: true, callId: `zadarma_${Date.now()}`, status: 'dialing', provider: this.name };
  }

  async testUlanish() {
    const key = String(this.s.telephonyApiKey || '').trim();
    const secret = String(this.s.telephonyApiSecret || '').trim();
    if (!key || !secret) return { ok: false, xabar: 'API kalitlar kiritilmagan' };
    const yol = '/v1/info/balance/';
    const md5 = crypto.createHash('md5').update('').digest('hex');
    const imza = Buffer.from(crypto.createHmac('sha1', secret).update(yol + '' + md5).digest('hex')).toString('base64');
    const r = await sorov('https://api.zadarma.com' + yol, { method: 'GET', headers: { Authorization: key + ':' + imza } });
    if (r.json && r.json.status === 'success') return { ok: true, xabar: 'Zadarma bilan aloqa bor. Balans: ' + (r.json.balance ?? '—') + ' ' + (r.json.currency || '') };
    return { ok: false, xabar: 'Zadarma javobi: ' + ((r.json && r.json.message) || r.matn || '').slice(0, 140) };
  }
  async hangupCall() { return { success: true }; }
}

// ═══════════════════════════════════════════════════════════════
// MANGO OFFICE
// ═══════════════════════════════════════════════════════════════
class MangoAdapter extends BaseTelephonyAdapter {
  constructor(sozlama = {}) { super('mango'); this.s = sozlama; }

  normalizeWebhookPayload(b = {}) {
    const dav = parseInt(b.duration || b.talk_time || 0) || 0;
    const yonalish = String(b.call_direction) === '2' || String(b.direction || '').startsWith('out') ? 'outgoing' : 'incoming';
    const st = holat(b.disconnect_reason || b.call_state || b.event, dav);
    return {
      callId: String(b.call_id || b.entry_id || `mango_${Date.now()}`),
      event: st === 'missed' ? 'missed' : 'completed',
      direction: yonalish,
      fromNumber: raqam(b.from?.number || b.from_number || b.caller_number),
      toNumber: raqam(b.to?.number || b.to_number || b.called_number) || (this.s.telephonyExtension || '101'),
      duration: dav,
      status: st,
      recordingUrl: b.recording_id ? String(b.recording_id) : null,
      startedAt: b.call_start ? new Date(Number(b.call_start) * 1000) : new Date(),
      endedAt: new Date(),
      raw: b
    };
  }

  /** Mango: sign = sha256(api_key + json + api_salt) */
  async initiateCall({ toNumber, fromExtension }) {
    const key = String(this.s.telephonyApiKey || '').trim();
    const salt = String(this.s.telephonyApiSecret || '').trim();
    const ichki = String(fromExtension || this.s.telephonyExtension || '').trim();
    if (!key || !salt || !ichki) return { success: false, xato: 'Mango Office sozlamalari to\'liq emas' };
    const data = JSON.stringify({ command_id: 'selo_' + Date.now(), from: { extension: ichki }, to_number: raqam(toNumber) });
    const sign = crypto.createHash('sha256').update(key + data + salt).digest('hex');
    const r = await sorov('https://app.mango-office.ru/vpbx/commands/callback', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ vpbx_api_key: key, sign, json: data }).toString()
    });
    if (!r.ok) return { success: false, xato: 'Mango javobi: ' + (r.matn || '').slice(0, 120) };
    return { success: true, callId: `mango_${Date.now()}`, status: 'dialing', provider: this.name };
  }

  async testUlanish() {
    if (!this.s.telephonyApiKey || !this.s.telephonyApiSecret) return { ok: false, xabar: 'API kalitlar kiritilmagan' };
    return { ok: true, xabar: 'Sozlamalar saqlandi. Haqiqiy tekshiruv birinchi qo\'ng\'iroqda bo\'ladi.' };
  }
  async hangupCall() { return { success: true }; }
}

// ═══════════════════════════════════════════════════════════════
// ASTERISK / FREEPBX (o'z serveringizdagi ATS)
// ═══════════════════════════════════════════════════════════════
class AsteriskAdapter extends BaseTelephonyAdapter {
  constructor(sozlama = {}) { super('asterisk'); this.s = sozlama; }

  normalizeWebhookPayload(b = {}) {
    const dav = parseInt(b.duration || b.billsec || b.talk_time || 0) || 0;
    const yonalish = String(b.direction || b.calltype || 'in').toLowerCase().startsWith('out') ? 'outgoing' : 'incoming';
    const st = holat(b.disposition || b.event || b.status, dav);
    return {
      callId: String(b.uniqueid || b.linkedid || b.call_id || `asterisk_${Date.now()}`),
      event: st === 'missed' ? 'missed' : 'completed',
      direction: yonalish,
      fromNumber: raqam(b.src || b.caller || b.from),
      toNumber: raqam(b.dst || b.exten || b.to) || (this.s.telephonyExtension || '101'),
      duration: dav,
      status: st,
      recordingUrl: b.recordingfile || b.record || null,
      startedAt: b.start ? new Date(b.start) : new Date(),
      endedAt: new Date(),
      raw: b
    };
  }

  /** Asterisk ARI: POST /ari/channels (originate) */
  async initiateCall({ toNumber, fromExtension }) {
    const baza = String(this.s.telephonyDomain || '').replace(/\/$/, '');
    const user = String(this.s.telephonyApiKey || '').trim();
    const parol = String(this.s.telephonyApiSecret || '').trim();
    const ichki = String(fromExtension || this.s.telephonyExtension || '101').trim();
    if (!baza || !user || !parol) return { success: false, xato: 'Asterisk sozlamalari to\'liq emas' };
    const auth = Buffer.from(user + ':' + parol).toString('base64');
    const url = baza + '/ari/channels?' + new URLSearchParams({
      endpoint: 'Local/' + raqam(toNumber) + '@from-internal',
      extension: ichki, context: 'from-internal', priority: '1', callerId: 'SeloCRM'
    }).toString();
    const r = await sorov(url, { method: 'POST', headers: { Authorization: 'Basic ' + auth } });
    if (!r.ok) return { success: false, xato: 'Asterisk ARI: ' + (r.matn || '').slice(0, 120) };
    return { success: true, callId: (r.json && r.json.id) || `ast_${Date.now()}`, status: 'dialing', provider: this.name };
  }

  async testUlanish() {
    const baza = String(this.s.telephonyDomain || '').replace(/\/$/, '');
    if (!baza) return { ok: false, xabar: 'ATS manzili kiritilmagan' };
    const auth = Buffer.from((this.s.telephonyApiKey || '') + ':' + (this.s.telephonyApiSecret || '')).toString('base64');
    const r = await sorov(baza + '/ari/asterisk/info', { method: 'GET', headers: { Authorization: 'Basic ' + auth } }, 8000);
    if (r.ok) return { ok: true, xabar: 'Asterisk bilan aloqa bor' + (r.json && r.json.system ? ' (' + r.json.system.version + ')' : '') };
    // Javob matni qaytarilmaydi — sozlamadagi manzil ichki xizmatga
    // ko'rsatilgan bo'lsa, uning javobini o'qish vositasiga aylanmasin.
    return { ok: false, xabar: 'Asterisk javob bermadi (HTTP ' + (r.status || '—') + ')' };
  }
  async hangupCall() { return { success: true }; }
}

module.exports = { OnlinePbxAdapter, SipuniAdapter, ZadarmaAdapter, MangoAdapter, AsteriskAdapter, raqam, holat, sorov };

const GenericTelephonyAdapter = require('./adapters/genericAdapter');
const MockTelephonyAdapter = require('./adapters/mockAdapter');
const {
  OnlinePbxAdapter, SipuniAdapter, ZadarmaAdapter, MangoAdapter, AsteriskAdapter
} = require('./adapters/sipAdapters');
const config = require('./config');

/**
 * Telefoniya adapteri fabrikasi.
 *
 * Ilgari adapter faqat TELEPHONY_PROVIDER env o'zgaruvchisi bo'yicha
 * tanlanardi — butun server uchun bitta provayder. Endi har bir korxona
 * o'z ATS'ini ulaydi, shuning uchun fabrikaga SHU korxonaning sozlamalari
 * (CompanySettings) uzatiladi va adapter o'sha kalitlar bilan ishlaydi.
 *
 * env sozlamasi orqaga moslik uchun zaxira sifatida qoladi: korxona hech
 * narsa tanlamagan bo'lsa, eski o'rnatmalar avvalgidek ishlayveradi.
 */
class TelephonyProviderFactory {
  /**
   * @param {string|null} providerName Majburiy provayder (ixtiyoriy)
   * @param {object} sozlama CompanySettings yozuvi (telephony* maydonlari)
   */
  static getAdapter(providerName, sozlama = {}) {
    const nom = String(
      providerName || sozlama.telephonyProvider || config.provider || 'generic'
    ).toLowerCase();

    switch (nom) {
      case 'mock':
      case 'test':       return new MockTelephonyAdapter();
      case 'onlinepbx':  return new OnlinePbxAdapter(sozlama);
      case 'sipuni':     return new SipuniAdapter(sozlama);
      case 'zadarma':    return new ZadarmaAdapter(sozlama);
      case 'mango':      return new MangoAdapter(sozlama);
      case 'asterisk':
      case 'freepbx':    return new AsteriskAdapter(sozlama);
      case 'generic':
      default:           return new GenericTelephonyAdapter();
    }
  }
}

module.exports = TelephonyProviderFactory;

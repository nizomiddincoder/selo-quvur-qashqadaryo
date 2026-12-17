/**
 * Selo AI — Mijozlar Suhbat Simulyatsiyasi va Jonli Javob Yordamchisi
 * Menejer xabar yozganda mijoz nomidan insoniy, tabiiy va aqlli o'zbek tilida javob qaytaradi.
 */

function generateRealisticClientReply(managerText, clientName) {
  const text = (managerText || '').toLowerCase();
  const firstName = (clientName || 'Mijoz').split(' ')[0];

  // 1. Narx, to'lov va chegirmalar
  if (text.includes('narx') || text.includes('so\'m') || text.includes('som') || text.includes('sum') || text.includes('to\'lov') || text.includes('tolov')) {
    const replies = [
      `Rahmat ma'lumot uchun! Nasiyaga olsa boshlang'ich to'lovi qancha bo'ladi?`,
      `Tushunarli. Agar naqd yoki karta orqali birdan to'lasam chegirma bormi?`,
      `Ajoyib! Click yoki Payme orqali to'lasam bo'ladimi?`,
      `Oylik to'lovi 3 oyga bo'lib to'lashda qanchadan to'g'ri keladi?`,
      `Narxi ma'qul keldi. Kafolati necha yil beriladi?`
    ];
    return replies[Math.floor(Math.random() * replies.length)];
  }

  // 2. Yetkazib berish va manzil
  if (text.includes('manzil') || text.includes('yetkaz') || text.includes('dostavka') || text.includes('qayer') || text.includes('shahar') || text.includes('viloyat')) {
    const replies = [
      `Manzilim: Toshkent shahri, Chilonzor 9-mavze, 14-uy. Ertaga soat 14:00 larda olib kela olasizmi?`,
      `Manzilim: Samarqand shahri, Registon ko'chasi. Viloyatga yetkazib berish bepulmi?`,
      `Farg'ona shahriga necha kunda yetib boradi?`,
      `Ha, uyda bo'laman. Haydovchi kelishidan 1 soat oldin telefon qilsa yaxshi bo'lardi.`
    ];
    return replies[Math.floor(Math.random() * replies.length)];
  }

  // 3. Telefon va aloqa
  if (text.includes('telefon') || text.includes('nomer') || text.includes('aloqa') || text.includes('bog\'lan')) {
    const replies = [
      `Telefon raqamim: +998 90 123 45 67. Telegramim ham shu raqamda ochilgan.`,
      `Raqamimni yozib oling: +998 93 345 67 89. Bemalol qo'ng'iroq qilaverasizlar.`,
      `Aloqadaman, bemalol telefon qilsangiz bo'ladi.`
    ];
    return replies[Math.floor(Math.random() * replies.length)];
  }

  // 4. Salomlashish
  if (text.includes('salom') || text.includes('assalom') || text.includes('xayrli') || text.includes('eshitaman')) {
    const replies = [
      `Assalomu alaykum! Sizlarda ushbu mahsulot omborda bormi hozir?`,
      `Va alaykum assalom! Mahsulotning kafolati va o'rnatib berish shartlari qanday?`,
      `Assalomu alaykum, yaxshimisiz? Nasiya savdoga rasmiylashtirish uchun qanday hujjatlar kerak bo'ladi?`
    ];
    return replies[Math.floor(Math.random() * replies.length)];
  }

  // 5. Tasdiqlash / Rahmat / Buyurtma
  if (text.includes('buyurtma') || text.includes('zakaz') || text.includes('rasmiy') || text.includes('shartnoma') || text.includes('rahmat') || text.includes('kutamiz')) {
    const replies = [
      `Katta rahmat! Buyurtmani tasdiqlayman, kutib qolaman.`,
      `Ajoyib, shartnomani rasmiylashtirib bersangiz bo'ladi. Hujjatlarim tayyor.`,
      `Rahmat sizga! Yetkazib berishganda joyida ko'rib to'lov qilaman.`,
      `Bo'ldi, tushundim. Xizmatingiz uchun minnatdorman!`
    ];
    return replies[Math.floor(Math.random() * replies.length)];
  }

  // Umumiy realistik insoniy javob
  const defaultReplies = [
    `Tushunarli, katta rahmat!`,
    `Ajoyib, ma'lumotlar uchun rahmat.`,
    `Ha, albatta. Barchasi tushunarli bo'ldi.`,
    `Rahmat, tez orada javobini aytaman.`,
    `Ma'qul keldi, sdelkani rasmiylashtiraversak bo'ladi.`
  ];
  return defaultReplies[Math.floor(Math.random() * defaultReplies.length)];
}

module.exports = { generateRealisticClientReply };

-- Trunk birlashtirish: baza (main, c837023) chizig'ida `db push` bilan kelgan
-- ustunlar endi migratsiya sifatida. Baza bilan ishlab turgan bazalarda bu
-- ustunlar ALLAQACHON bor — shuning uchun IF NOT EXISTS (migrate-deploy.js
-- 0_init'ni baseline qilgach, bu fayl ham xatosiz o'tadi).

-- Sayt formasi integratsiyasi (src/services/siteForm.js): saytga qo'yiladigan
-- ochiq kalit (asosiy webhookToken'dan alohida), ruxsat etilgan domenlar,
-- oxirgi rad etilgan ariza (diagnostika).
ALTER TABLE "CompanySettings" ADD COLUMN IF NOT EXISTS "siteFormKey" TEXT;
ALTER TABLE "CompanySettings" ADD COLUMN IF NOT EXISTS "siteFormDomains" TEXT;
ALTER TABLE "CompanySettings" ADD COLUMN IF NOT EXISTS "siteFormLastError" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "CompanySettings_siteFormKey_key" ON "CompanySettings"("siteFormKey");

-- Oy avtomatik yopilishi (src/services/periodClose.js runAutoClose): admin
-- oyni qayta ochgan oy — shu oy davomida avtomatik qayta yopilmaydi.
ALTER TABLE "CompanySettings" ADD COLUMN IF NOT EXISTS "periodAutoPausedMonth" TEXT;

-- Kunlik hisobot → Telegram (src/services/dailyReportTelegram.js): bot tokeni
-- (secretBox bilan shifrlangan) va sozlama JSON.
ALTER TABLE "CompanySettings" ADD COLUMN IF NOT EXISTS "dailyReportBotToken" TEXT;
ALTER TABLE "CompanySettings" ADD COLUMN IF NOT EXISTS "dailyReportTelegram" TEXT;

-- Xodimlar onlayn ish vaqti (presence): oxirgi AKTIV signal — yashirin
-- yorliqning "tanaffus" signali aktiv yorliqdagi ish vaqtini buzmasin.
ALTER TABLE "user_session_logs" ADD COLUMN IF NOT EXISTS "lastActiveAt" TIMESTAMP(3);

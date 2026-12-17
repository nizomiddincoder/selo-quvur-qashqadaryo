-- Audit O-08 / F-10: sxema sifati.

-- 1) CompanySettings: har tenant uchun bitta qator. Dublikatlar bo'lsa —
--    eng birinchi (eng kichik id) qator saqlanadi (findFirst shu qatorni
--    qaytarib kelgan, ya'ni sozlamalar shunda), qolganlari o'chiriladi.
DELETE FROM "CompanySettings" c
 USING "CompanySettings" d
 WHERE c."tenantId" = d."tenantId" AND c.id > d.id;
DROP INDEX IF EXISTS "CompanySettings_tenantId_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "CompanySettings_tenantId_key" ON "CompanySettings"("tenantId");

-- 2) Deal.quantity — miqdor (dona); tan narx = katalog narxi × miqdor
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "quantity" INTEGER NOT NULL DEFAULT 1;

-- 3) Tez-tez ishlatiladigan filtrlar uchun indekslar
CREATE INDEX IF NOT EXISTS "Deal_tenantId_stageId_idx" ON "Deal"("tenantId", "stageId");
CREATE INDEX IF NOT EXISTS "Deal_tenantId_status_idx" ON "Deal"("tenantId", "status");
CREATE INDEX IF NOT EXISTS "Task_tenantId_completed_dueDate_idx" ON "Task"("tenantId", "completed", "dueDate");
CREATE INDEX IF NOT EXISTS "call_logs_tenantId_createdAt_idx" ON "call_logs"("tenantId", "createdAt");
CREATE INDEX IF NOT EXISTS "InstagramMessage_clientId_timestamp_idx" ON "InstagramMessage"("clientId", "timestamp");
CREATE INDEX IF NOT EXISTS "TelegramMessage_clientId_timestamp_idx" ON "TelegramMessage"("clientId", "timestamp");

-- 4) Kodda umuman ishlatilmaydigan (0 ta murojaat, 0 qator) jadvallar
DROP TABLE IF EXISTS "subscriptions";
DROP TABLE IF EXISTS "invoices";
DROP TABLE IF EXISTS "InstagramAccount";
DROP TABLE IF EXISTS "activities";

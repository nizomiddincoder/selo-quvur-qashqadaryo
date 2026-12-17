-- Lead idempotentligi: provayder (Meta / Make / Yuboraman) bir xil leadni
-- qayta yuborsa ikkinchi kartochka ochilmasin. Ilgari "Lead ID: X" izoh
-- matnida qidirilardi va izoh tozalanganda ishlamay qolardi (audit C-03).
ALTER TABLE "Deal" ADD COLUMN IF NOT EXISTS "externalLeadId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Deal_tenantId_externalLeadId_key" ON "Deal"("tenantId", "externalLeadId");

-- AI qo'ng'iroq tahlili urinishlari — xarajat nazorati (audit I-07).
ALTER TABLE "call_logs" ADD COLUMN IF NOT EXISTS "aiAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "call_logs" ADD COLUMN IF NOT EXISTS "aiLastError" TEXT;

-- Yangi lead avtomatik taqsimlash rejimi (audit I-04).
ALTER TABLE "CompanySettings" ADD COLUMN IF NOT EXISTS "leadAssignMode" TEXT NOT NULL DEFAULT 'none';

-- Nasiya oyi: qisman to'lov va yopilgan sana (src/services/nasiyaSchedule.js)
ALTER TABLE "Installment" ADD COLUMN IF NOT EXISTS "paidAmount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Installment" ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3);
-- Mavjud ma'lumot: to'langan deb belgilangan oylar to'liq to'langan
UPDATE "Installment" SET "paidAmount" = "amount", "paidAt" = COALESCE("paidAt", "updatedAt") WHERE "paid" = true AND "paidAmount" = 0;

-- "Deal"."contactPhone2" hech qachon schema.prisma'da bo'lmagan: u faqat
-- src/config/database.js va src/startup/initDb.js dagi xom
-- `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` ro'yxatlari orqali yaratilardi,
-- keyin har `prisma db push --accept-data-loss` uni o'chirardi va keyingi
-- boot yana bo'sh holda yaratardi. Kod uni bazadan hech qachon o'qimaydi
-- (deals.js so'rov tanasidan olib Client.phone2 ga yozadi) — o'lik ustun.
-- Baseline (0_init) sxemadan olingan, shuning uchun yangi bazada bu ustun
-- yo'q; eski bazalarda IF EXISTS bilan olib tashlanadi.
ALTER TABLE "Deal" DROP COLUMN IF EXISTS "contactPhone2";

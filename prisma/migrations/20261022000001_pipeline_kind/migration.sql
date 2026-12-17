-- Voronka turi (sales | delivery | nasiya) — nom evristikasi o'rniga (audit C-14).
ALTER TABLE "Pipeline" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'sales';

-- Mavjud ma'lumot: ilgari yetkazib berish voronkasi NOMI bo'yicha
-- ('zakaz', 'yetkaz', 'dostav', 'holat', 'delivery', 'order'), nasiya
-- voronkasi 'nasiya' so'zi bo'yicha aniqlanardi — bir martalik ko'chirish.
UPDATE "Pipeline" SET "kind" = 'delivery'
 WHERE "isDefault" = false AND "kind" = 'sales'
   AND lower("name") ~ '(zakaz|yetkaz|dostav|holat|delivery|order)';
UPDATE "Pipeline" SET "kind" = 'nasiya'
 WHERE "isDefault" = false AND "kind" = 'sales'
   AND lower("name") ~ 'nasiya';

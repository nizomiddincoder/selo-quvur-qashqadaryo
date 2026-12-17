-- SaaS poydevori: tarif build-vaqtida emas, TENANT darajasida.
--
-- tenants.plan ilgari "free | starter | pro | enterprise" izohli, hech qaerda
-- o'qilmaydigan ustun edi (modul cheklovi src/config/edition.js dagi qattiq
-- EDITION bilan ishlardi). Endi plan = basic | pro | premium | selo va
-- hasModule()/requireModule() shu qiymatga qaraydi.
--
-- Mavjud tenantlar BUILD tarifini (EDITION) olishi kerak. Migratsiya SQL
-- statik, EDITION esa kodda — shuning uchun eski qatorlar 'legacy' deb
-- belgilanadi, server ishga tushganda initDb.ensureTenantPlans() ularni
-- EDITION qiymatiga o'tkazadi (noma'lum plan hasModule'da ham EDITION
-- zaxirasiga tushadi — oraliqda ham hech narsa yopilib qolmaydi).

ALTER TABLE "tenants" ADD COLUMN "isDemo" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "tenants" ADD COLUMN "trialEndsAt" TIMESTAMP(3);
ALTER TABLE "tenants" ALTER COLUMN "plan" SET DEFAULT 'premium';

UPDATE "tenants" SET "plan" = 'legacy' WHERE "plan" NOT IN ('basic', 'pro', 'premium', 'selo') OR "plan" = 'pro';

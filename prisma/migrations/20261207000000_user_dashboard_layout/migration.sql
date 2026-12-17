-- Tahlil sahifasi: har bir xodimning shaxsiy vidjet joylashuvi.
-- NULL bo'lsa kompaniya standarti (CompanySettings.dashboardLayout) amal qiladi.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "dashboardLayout" TEXT;

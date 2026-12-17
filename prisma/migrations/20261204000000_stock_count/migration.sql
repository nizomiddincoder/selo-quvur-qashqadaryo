-- Inventarizatsiya (sanoq) hujjatlari — src/services/stockCount.js
CREATE TABLE IF NOT EXISTS "stock_counts" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "warehouse" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "notes" TEXT,
    "items" JSONB NOT NULL DEFAULT '[]',
    "shortage" INTEGER NOT NULL DEFAULT 0,
    "surplus" INTEGER NOT NULL DEFAULT 0,
    "createdById" INTEGER,
    "createdByName" TEXT,
    "appliedAt" TIMESTAMP(3),
    "appliedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "stock_counts_tenantId_status_idx" ON "stock_counts"("tenantId", "status");
DO $$ BEGIN
  ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

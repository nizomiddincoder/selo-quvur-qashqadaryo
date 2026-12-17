-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "clientType" TEXT NOT NULL DEFAULT 'RETAIL',
ADD COLUMN     "creditLimit" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "Installment" ADD COLUMN     "smsSentAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "linkCode" TEXT,
ADD COLUMN     "staffOnly" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "tgChatId" TEXT,
ADD COLUMN     "workStart" TEXT;

-- AlterTable
ALTER TABLE "sms_messages" ADD COLUMN     "installmentId" INTEGER;

-- CreateTable
CREATE TABLE "PipeProduct" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'metr',
    "diameterMm" DOUBLE PRECISION,
    "wallMm" DOUBLE PRECISION,
    "pressureClass" TEXT,
    "retailPrice" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "dealerPrice" DOUBLE PRECISION,
    "minStock" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "stock" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "avgCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "lowAlerted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PipeProduct_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeRecipe" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "productId" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PipeRecipe_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeRecipeLine" (
    "id" SERIAL NOT NULL,
    "recipeId" INTEGER NOT NULL,
    "rawId" INTEGER NOT NULL,
    "qtyPerUnit" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "PipeRecipeLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeSupplier" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PipeSupplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeReceipt" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "supplierId" INTEGER,
    "productId" INTEGER NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,
    "unitPrice" DOUBLE PRECISION NOT NULL,
    "total" DOUBLE PRECISION NOT NULL,
    "receiptDate" DATE NOT NULL,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PipeReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeProductionOrder" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "productId" INTEGER NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,
    "scrapPercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "extraCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "rawCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "unitCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "prodDate" DATE NOT NULL,
    "note" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PipeProductionOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeProductionItem" (
    "id" SERIAL NOT NULL,
    "orderId" INTEGER NOT NULL,
    "rawId" INTEGER NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "PipeProductionItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeStockMove" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "productId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "refType" TEXT,
    "refId" INTEGER,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PipeStockMove_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeClientPrice" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "clientId" INTEGER NOT NULL,
    "productId" INTEGER NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "PipeClientPrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeSaleLine" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "dealId" INTEGER NOT NULL,
    "productId" INTEGER NOT NULL,
    "qty" DOUBLE PRECISION NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "unitCost" DOUBLE PRECISION NOT NULL,
    "total" DOUBLE PRECISION NOT NULL,
    "cost" DOUBLE PRECISION NOT NULL,
    "profit" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "PipeSaleLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeNotifyRecipient" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'ADMIN',
    "events" TEXT NOT NULL DEFAULT 'PAYMENT,LOW_STOCK,OVERDUE_DIGEST',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PipeNotifyRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PipeExpenseCategory" (
    "id" SERIAL NOT NULL,
    "tenantId" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PipeExpenseCategory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PipeProduct_tenantId_kind_idx" ON "PipeProduct"("tenantId", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "PipeRecipe_productId_key" ON "PipeRecipe"("productId");

-- CreateIndex
CREATE INDEX "PipeReceipt_tenantId_receiptDate_idx" ON "PipeReceipt"("tenantId", "receiptDate");

-- CreateIndex
CREATE INDEX "PipeProductionOrder_tenantId_prodDate_idx" ON "PipeProductionOrder"("tenantId", "prodDate");

-- CreateIndex
CREATE INDEX "PipeStockMove_productId_createdAt_idx" ON "PipeStockMove"("productId", "createdAt");

-- CreateIndex
CREATE INDEX "PipeStockMove_tenantId_createdAt_idx" ON "PipeStockMove"("tenantId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PipeClientPrice_clientId_productId_key" ON "PipeClientPrice"("clientId", "productId");

-- CreateIndex
CREATE INDEX "PipeSaleLine_dealId_idx" ON "PipeSaleLine"("dealId");

-- CreateIndex
CREATE UNIQUE INDEX "PipeExpenseCategory_tenantId_name_key" ON "PipeExpenseCategory"("tenantId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "User_linkCode_key" ON "User"("linkCode");

-- AddForeignKey
ALTER TABLE "PipeRecipe" ADD CONSTRAINT "PipeRecipe_productId_fkey" FOREIGN KEY ("productId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeRecipeLine" ADD CONSTRAINT "PipeRecipeLine_recipeId_fkey" FOREIGN KEY ("recipeId") REFERENCES "PipeRecipe"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeRecipeLine" ADD CONSTRAINT "PipeRecipeLine_rawId_fkey" FOREIGN KEY ("rawId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeReceipt" ADD CONSTRAINT "PipeReceipt_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "PipeSupplier"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeReceipt" ADD CONSTRAINT "PipeReceipt_productId_fkey" FOREIGN KEY ("productId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeProductionOrder" ADD CONSTRAINT "PipeProductionOrder_productId_fkey" FOREIGN KEY ("productId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeProductionItem" ADD CONSTRAINT "PipeProductionItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "PipeProductionOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeProductionItem" ADD CONSTRAINT "PipeProductionItem_rawId_fkey" FOREIGN KEY ("rawId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeStockMove" ADD CONSTRAINT "PipeStockMove_productId_fkey" FOREIGN KEY ("productId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeClientPrice" ADD CONSTRAINT "PipeClientPrice_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeClientPrice" ADD CONSTRAINT "PipeClientPrice_productId_fkey" FOREIGN KEY ("productId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeSaleLine" ADD CONSTRAINT "PipeSaleLine_dealId_fkey" FOREIGN KEY ("dealId") REFERENCES "Deal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PipeSaleLine" ADD CONSTRAINT "PipeSaleLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "PipeProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- CreateTable
CREATE TABLE "FaireProduct" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FaireProduct_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FaireProduct_sku_key" ON "FaireProduct"("sku");

-- CreateTable
CREATE TABLE "FaireRequestItem" (
    "id" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "productId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "notes" TEXT,
    "fulfilled" BOOLEAN NOT NULL DEFAULT false,
    "fulfilledById" TEXT,
    "fulfilledAt" TIMESTAMP(3),
    "requestedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FaireRequestItem_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FaireRequestItem_date_idx" ON "FaireRequestItem"("date");
CREATE INDEX "FaireRequestItem_productId_idx" ON "FaireRequestItem"("productId");

ALTER TABLE "FaireRequestItem" ADD CONSTRAINT "FaireRequestItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "FaireProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FaireRequestItem" ADD CONSTRAINT "FaireRequestItem_fulfilledById_fkey" FOREIGN KEY ("fulfilledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "FaireRequestItem" ADD CONSTRAINT "FaireRequestItem_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

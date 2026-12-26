-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "freeTryOnCredits" INTEGER NOT NULL DEFAULT 3,
    "privacyMode" TEXT NOT NULL DEFAULT 'L1_PRESET',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BodyProfile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "heightCm" REAL NOT NULL,
    "weightKg" REAL NOT NULL,
    "chestCm" REAL,
    "waistCm" REAL,
    "hipCm" REAL,
    "shoulderCm" REAL,
    "bodyShape" TEXT,
    "skinTone" TEXT,
    "presetAvatarId" TEXT NOT NULL DEFAULT 'female-standard-m',
    "styleMemoryJson" TEXT NOT NULL DEFAULT '{"liked":[],"avoid":[]}',
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "BodyProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "WardrobeItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "fitStyle" TEXT NOT NULL,
    "season" TEXT,
    "summaryText" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WardrobeItem_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GarmentAnalysis" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "imageSha256" TEXT NOT NULL,
    "title" TEXT,
    "platformTag" TEXT,
    "priceCny" REAL,
    "category" TEXT NOT NULL,
    "parsedSpecsJson" TEXT NOT NULL,
    "fitReportJson" TEXT NOT NULL,
    "wardrobeScore" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GarmentAnalysis_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TryOnLook" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slotsJson" TEXT NOT NULL,
    "localImageKey" TEXT NOT NULL,
    "pkGroupName" TEXT,
    "priceCny" REAL,
    "platformTag" TEXT,
    "isFavorite" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TryOnLook_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LiveUsageCounter" (
    "scopeKey" TEXT NOT NULL PRIMARY KEY,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "BodyProfile_userId_key" ON "BodyProfile"("userId");

-- CreateIndex
CREATE INDEX "WardrobeItem_userId_idx" ON "WardrobeItem"("userId");

-- CreateIndex
CREATE INDEX "GarmentAnalysis_userId_createdAt_idx" ON "GarmentAnalysis"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "GarmentAnalysis_userId_imageSha256_key" ON "GarmentAnalysis"("userId", "imageSha256");

-- CreateIndex
CREATE INDEX "TryOnLook_userId_isFavorite_idx" ON "TryOnLook"("userId", "isFavorite");

-- CreateIndex
CREATE INDEX "LiveUsageCounter_updatedAt_idx" ON "LiveUsageCounter"("updatedAt");


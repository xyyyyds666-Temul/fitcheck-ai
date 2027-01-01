import { PrismaClient } from '@prisma/client';

const globalForPrisma = globalThis as unknown as {
  fitcheckPrisma?: PrismaClient;
  fitcheckPrismaOverride?: PrismaClient;
};

export const prisma: PrismaClient =
  globalForPrisma.fitcheckPrisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === 'development' ? ['error', 'warn'] : ['error'],
  });

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.fitcheckPrisma = prisma;
}

export function getPrismaClient(): PrismaClient {
  return globalForPrisma.fitcheckPrismaOverride ?? prisma;
}

export function isDefaultPrismaClient(db: PrismaClient): boolean {
  return db === prisma && !globalForPrisma.fitcheckPrismaOverride;
}

/**
 * Client-safe shared constants & types for garment analysis (no Prisma / node:crypto imports).
 */
export const PLATFORM_TAG_OPTIONS = [
  '淘宝',
  '天猫',
  '拼多多',
  '小红书',
  '抖音',
  '京东',
  '线下/其他',
] as const;

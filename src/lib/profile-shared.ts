/**
 * Client-safe shared constants and types for personal profile, privacy tiers, and wardrobe items.
 * Contains ZERO Prisma or Node-only runtime imports so client components never pull server ORM stubs.
 */
export type PrivacyMode = 'L1_PRESET' | 'L2_BLUR_FACE' | 'L3_FULL_LOCAL';

export const PRIVACY_MODES: readonly PrivacyMode[] = [
  'L1_PRESET',
  'L2_BLUR_FACE',
  'L3_FULL_LOCAL',
] as const;

export const WARDROBE_CATEGORIES = [
  'top',
  'bottom',
  'outerwear',
  'dress',
  'accessory',
] as const;
export type WardrobeCategory = (typeof WARDROBE_CATEGORIES)[number];

export const WARDROBE_CATEGORY_LABELS: Record<WardrobeCategory, string> = {
  top: '上装',
  bottom: '下装',
  outerwear: '外套',
  dress: '连衣裙/套装',
  accessory: '鞋包/配饰',
};

export const BODY_SHAPE_OPTIONS = [
  'H型（匀称直筒）',
  '梨形（假胯宽/臀腿丰满）',
  '苹果型（腰腹圆润/四肢纤细）',
  '沙漏型（胸臀丰满/腰线明显）',
  '倒三角（宽肩窄臀）',
] as const;

export const SKIN_TONE_OPTIONS = [
  '冷白皮',
  '自然偏白',
  '自然暖调',
  '小麦健康色',
] as const;

import type { DimensionPreferences, ScoreDimensionKey } from './scoring';

export const MAX_WARDROBE_ITEMS_PER_USER = 50;
export const DESTROY_CONFIRM_PHRASE = 'DESTROY';

export interface StyleMemory {
  liked: string[];
  avoid: string[];
  priorityRanking?: ScoreDimensionKey[];
  dimensionPreferences?: DimensionPreferences;
}

export interface SerializedBodyProfile {
  id: string;
  userId: string;
  heightCm: number;
  weightKg: number;
  chestCm: number | null;
  waistCm: number | null;
  hipCm: number | null;
  shoulderCm: number | null;
  bodyShape: string | null;
  skinTone: string | null;
  presetAvatarId: string;
  presetAvatarLocked: boolean;
  styleMemory: StyleMemory;
  updatedAt: string;
}

export interface SerializedWardrobeItem {
  id: string;
  userId: string;
  name: string;
  category: WardrobeCategory;
  color: string;
  fitStyle: string;
  season: string | null;
  summaryText: string;
  createdAt: string;
}

export interface UserMemorySnapshot {
  userId: string;
  username: string;
  email: string;
  privacyMode: PrivacyMode;
  freeTryOnCredits: number;
  bodyProfile: SerializedBodyProfile | null;
  wardrobeItems: SerializedWardrobeItem[];
}

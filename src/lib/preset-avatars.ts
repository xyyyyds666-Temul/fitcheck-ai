export interface PresetAvatarSpec {
  id: string;
  label: string;
  badge: string;
  heightRangeLabel: string;
  bmiRangeLabel: string;
  silhouetteDesc: string;
  svgUrl: string;
  group: 'female' | 'male';
}

export const DEFAULT_PRESET_AVATAR_ID = 'female-standard-m';

export const PRESET_AVATARS: readonly PresetAvatarSpec[] = [
  {
    id: 'female-petite-s',
    label: '娇小纤细 S',
    badge: '小个子 · 窄肩纤薄',
    heightRangeLabel: '150~160 cm',
    bmiRangeLabel: 'BMI < 19.5',
    silhouetteDesc: '适合测试短款上衣与高腰裤比例，严防长款压身高',
    svgUrl: '/avatars/female-petite-s.svg',
    group: 'female',
  },
  {
    id: 'female-standard-m',
    label: '标准匀称 M',
    badge: '默认基准 · 匀称 H/沙漏',
    heightRangeLabel: '158~168 cm',
    bmiRangeLabel: 'BMI 19.0~22.5',
    silhouetteDesc: '国内主流女装 M 码试衣基准台，肩腰臀比例均衡',
    svgUrl: '/avatars/female-standard-m.svg',
    group: 'female',
  },
  {
    id: 'female-pear-m',
    label: '梨形微丰 M/L',
    badge: '上窄下宽 · 臀腿丰满',
    heightRangeLabel: '156~168 cm',
    bmiRangeLabel: 'BMI 20.5~24.5',
    silhouetteDesc: '重点校验高腰阔腿/A字裙对假胯宽与大腿围的包容度',
    svgUrl: '/avatars/female-pear-m.svg',
    group: 'female',
  },
  {
    id: 'female-curvy-l',
    label: '丰盈圆润 L/XL',
    badge: '苹果/丰满型 · 胸腰余量敏感',
    heightRangeLabel: '156~170 cm',
    bmiRangeLabel: 'BMI ≥ 23.5',
    silhouetteDesc: '重点校验胸围与腰腹平铺余量，避雷紧绷显壮面料',
    svgUrl: '/avatars/female-curvy-l.svg',
    group: 'female',
  },
  {
    id: 'female-tall-m',
    label: '高挑修长 M/L',
    badge: '高个子 · 长手长腿',
    heightRangeLabel: '168~180 cm',
    bmiRangeLabel: 'BMI 18.5~23.0',
    silhouetteDesc: '重点校验袖长、裤长是否吊脚，适配长风衣与大廓形',
    svgUrl: '/avatars/female-tall-m.svg',
    group: 'female',
  },
  {
    id: 'male-lean-m',
    label: '清瘦少年感 M/L',
    badge: '窄肩清瘦 · 干净利落',
    heightRangeLabel: '168~178 cm',
    bmiRangeLabel: 'BMI < 20.5',
    silhouetteDesc: '适合校验落肩卫衣与夹克肩线支撑感，避免空荡显垮',
    svgUrl: '/avatars/male-lean-m.svg',
    group: 'male',
  },
  {
    id: 'male-standard-l',
    label: '男士标准匀称 L',
    badge: '匀称直筒 · 日常主力',
    heightRangeLabel: '172~182 cm',
    bmiRangeLabel: 'BMI 20.5~24.0',
    silhouetteDesc: '国内主流男装 L/XL 试衣基准台，适配通勤与休闲版型',
    svgUrl: '/avatars/male-standard-l.svg',
    group: 'male',
  },
  {
    id: 'male-athletic-xl',
    label: '宽肩厚实 XL/2XL',
    badge: '倒三角/微壮 · 肩胸宽厚',
    heightRangeLabel: '175~190 cm',
    bmiRangeLabel: 'BMI ≥ 24.0',
    silhouetteDesc: '重点校验肩宽、胸围与袖笼余量，严防腋下卡紧',
    svgUrl: '/avatars/male-athletic-xl.svg',
    group: 'male',
  },
] as const;

const PRESET_AVATAR_ID_SET = new Set<string>(PRESET_AVATARS.map(item => item.id));

export function isValidPresetAvatarId(id: string | undefined | null): id is string {
  return typeof id === 'string' && PRESET_AVATAR_ID_SET.has(id);
}

export function getPresetAvatarById(id: string | undefined | null): PresetAvatarSpec {
  const matched = PRESET_AVATARS.find(item => item.id === id);
  return matched ?? PRESET_AVATARS[1];
}

export function recommendPresetAvatarId(input: {
  heightCm: number;
  weightKg: number;
  bodyShape?: string | null;
  preferredGroup?: 'female' | 'male';
}): string {
  const heightM = Math.max(1.2, Math.min(2.3, input.heightCm / 100));
  const bmi = input.weightKg / (heightM * heightM);
  const shape = (input.bodyShape ?? '').toLowerCase();

  // Infer group: explicit preference > male height/shoulder cue > default female.
  const isMaleGroup =
    input.preferredGroup === 'male' ||
    shape.includes('男士') ||
    (input.preferredGroup !== 'female' && input.heightCm >= 176 && !shape.includes('梨') && !shape.includes('沙漏'));

  if (isMaleGroup) {
    if (bmi < 20.5) return 'male-lean-m';
    if (bmi >= 24.2 || shape.includes('倒三角')) return 'male-athletic-xl';
    return 'male-standard-l';
  }

  if (shape.includes('梨')) {
    return 'female-pear-m';
  }
  if (bmi >= 23.5 || shape.includes('苹果')) {
    return 'female-curvy-l';
  }
  if (input.heightCm >= 168) {
    return 'female-tall-m';
  }
  if (input.heightCm <= 159 && bmi < 20) {
    return 'female-petite-s';
  }
  return DEFAULT_PRESET_AVATAR_ID;
}

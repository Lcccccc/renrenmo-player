/**
 * 百相戏台的无属性幻化解锁目录。客户端只负责按颜色渲染光影，
 * 服务端和存档只记录当前装备的幻化编号和解锁列表。
 */
export const COSMETIC_SLOTS = ['weapon', 'body'] as const;
export type CosmeticSlot = (typeof COSMETIC_SLOTS)[number];

export const COSMETIC_SLOT_NAMES: Readonly<Record<CosmeticSlot, string>> = {
  weapon: '武器幻化',
  body: '周身幻化',
};

export interface CosmeticDef {
  id: string;
  slot: CosmeticSlot;
  name: string;
  desc: string;
  /** 主光点颜色。 */
  color: number;
  /** 星辉核心颜色。 */
  core: number;
}

export const COSMETICS: readonly CosmeticDef[] = [
  { id: 'ember_flow', slot: 'weapon', name: '赤烬流火', desc: '刀锋与枪口围着橙红流火与金色火星。', color: 0xff6a2f, core: 0xffe7a6 },
  { id: 'frost_lotus', slot: 'weapon', name: '霜月寒辉', desc: '刃面亮起冰蓝寒光与月白星点。', color: 0x4cc9ff, core: 0xe8fbff },
  { id: 'thunder_crown', slot: 'weapon', name: '紫电金雷', desc: '紫电沿刃游走，金雷沿锋口明灭。', color: 0x9b6bff, core: 0xffe27d },
  { id: 'jade_breeze', slot: 'weapon', name: '清风灵息', desc: '青绿灵光随刃流转，像林间晚风。', color: 0x3be0a0, core: 0xd8fff0 },
  { id: 'prism_star', slot: 'weapon', name: '星穹幻彩', desc: '星彩光点沿武器真实刃线流动。', color: 0xff5ec4, core: 0x9ff7ff },
  { id: 'aurora_ribbon', slot: 'body', name: '极光流带', desc: '周身升起青紫极光，脚下生辉。', color: 0x5ecbff, core: 0xe6d4ff },
  { id: 'ember_halo', slot: 'body', name: '余烬披身', desc: '一圈暖金余烬贴着肩背向上升起。', color: 0xff8a3d, core: 0xfff0b8 },
  { id: 'star_dust', slot: 'body', name: '星辉披辉', desc: '紫色星点披在身侧，行走时不停闪动。', color: 0xb58cff, core: 0xffffff },
];

const COSMETIC_BY_ID = new Map(COSMETICS.map(def => [def.id, def]));

export function isCosmeticId(value: unknown): value is string {
  return typeof value === 'string' && COSMETIC_BY_ID.has(value);
}

export function cosmeticDef(id: string | undefined, slot?: CosmeticSlot): CosmeticDef | undefined {
  if (!id) return undefined;
  const def = COSMETIC_BY_ID.get(id);
  if (!def || (slot && def.slot !== slot)) return undefined;
  return def;
}

export function cosmeticsForSlot(slot: CosmeticSlot): readonly CosmeticDef[] {
  return COSMETICS.filter(def => def.slot === slot);
}
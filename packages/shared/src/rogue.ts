import {
  DUNGEON_BOSSES, DUNGEON_ERRORS, DUNGEON_ROOMS,
} from './dungeon';
import type {
  DungeonBossDef, DungeonErrorReason, DungeonMemberView, DungeonWaveMonster,
} from './dungeon';
import type { CosmeticDef } from './cosmetics';
import type { Point } from './pathfinding';

/**
 * 百相戏台：1–4 人随机演练副本的共享规则、文案和纯函数。
 * 服务端负责随机幕次、怪物、戏签与首领结算；客户端只展示 `rogueState`。
 */
export const ROGUE_ERROR_REASONS = [
  'inTrial', 'notInTrial', 'dead', 'busy', 'notLeader', 'levelTooLow',
  'partyTooLarge', 'partyMemberIneligible', 'ended', 'invalidChoice', 'cosmeticLocked',
] as const;
export type RogueErrorReason = Extract<DungeonErrorReason, 'inTrial' | 'notInTrial' | 'dead' | 'busy' | 'notLeader' | 'levelTooLow' | 'partyTooLarge' | 'partyMemberIneligible' | 'ended'> | 'invalidChoice' | 'cosmeticLocked';

export const ROGUE_ERRORS: Readonly<Record<RogueErrorReason, string>> = {
  ...DUNGEON_ERRORS,
  invalidChoice: '这枚戏签已经失效，请重新选择。',
  cosmeticLocked: '该幻化尚未解锁，无法装备。',
};

/** 戏台入口沿用未归之门入口，进入后直接传送到随机幕次的戏台。 */
export const ROGUE_ENTRY: Point = { x: 263, z: 346 };

export const ROGUE_ARENAS = [
  DUNGEON_ROOMS[0], DUNGEON_ROOMS[1], DUNGEON_ROOMS[2], DUNGEON_ROOMS[3],
  DUNGEON_ROOMS[4], DUNGEON_ROOMS[5], DUNGEON_ROOMS[6], DUNGEON_ROOMS[7],
] as const;

export const ROGUE_FINAL_ROOM = DUNGEON_ROOMS[8];

export const ROGUE_BOON_IDS = ['flame', 'guard', 'ember', 'spring', 'frenzy'] as const;
export type RogueBoonId = (typeof ROGUE_BOON_IDS)[number];

export interface RogueBoonDef {
  id: RogueBoonId;
  name: string;
  desc: string;
}

export const ROGUE_BOONS: readonly RogueBoonDef[] = [
  { id: 'flame', name: '炽焰戏签', desc: '全队造成伤害提高 18%，可重复叠加。' },
  { id: 'guard', name: '坚壁戏签', desc: '全队受到伤害降低 12%，最多叠加 4 层。' },
  { id: 'ember', name: '余烬戏签', desc: '全队额外获得 1 次团灭重燃，最多叠加 3 次。' },
  { id: 'spring', name: '回春戏签', desc: '立刻回复全队 40% 生命，之后每幕开场回复 8% 生命。' },
  { id: 'frenzy', name: '狂戏戏签', desc: '全队造成伤害提高 30%，但受到伤害提高 15%。' },
];

export type RogueBoons = Record<RogueBoonId, number>;
export function emptyRogueBoons(): RogueBoons {
  return { flame: 0, guard: 0, ember: 0, spring: 0, frenzy: 0 };
}

export function rogueBoonDef(id: RogueBoonId): RogueBoonDef {
  return ROGUE_BOONS.find(def => def.id === id) ?? ROGUE_BOONS[0];
}

export function rogueBoonDamageMultiplier(boons: RogueBoons): number {
  return 1 + 0.18 * boons.flame + 0.30 * boons.frenzy;
}

export function rogueBoonDamageTakenMultiplier(boons: RogueBoons): number {
  return Math.max(0.4, 1 - 0.12 * Math.min(4, boons.guard) + 0.15 * boons.frenzy);
}

/** 选择本幕三枚不同戏签；已叠满的坚壁与余烬不再出现。 */
export function rollRogueChoices(boons: RogueBoons, random: () => number = Math.random): RogueBoonId[] {
  const pool = ROGUE_BOON_IDS.filter(id =>
    (id !== 'guard' || boons.guard < 4) && (id !== 'ember' || boons.ember < 3));
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, 3);
}

export interface RogueEncounterMonster {
  kind: DungeonWaveMonster['kind'];
  name: string;
  levelOffset?: number;
  elite?: boolean;
  hpMultiplier?: number;
  damageMultiplier?: number;
  dx: number;
  dz: number;
}

export interface RogueEncounterDef {
  id: string;
  name: string;
  hint: string;
  monsters: readonly RogueEncounterMonster[];
}

/** 五种随机小怪群，按当前戏台中心加偏移生成，复用现有副本怪物与技能。 */
export const ROGUE_ENCOUNTERS: readonly RogueEncounterDef[] = [
  {
    id: 'night_patrol',
    name: '巡夜旧部',
    hint: '守夜校尉带着卫士与随从，先集火领队。',
    monsters: [
      { kind: 'skullGhost', name: '巡夜校尉', levelOffset: 0, elite: true, hpMultiplier: 1.1, damageMultiplier: 1.05, dx: 0, dz: -3 },
      { kind: 'skullGhost', name: '守影卫士', dx: -2.2, dz: 1.2 },
      { kind: 'skullGhost', name: '守影卫士', dx: 2.2, dz: 1.2 },
      { kind: 'ghost', name: '鸣钟随从', dx: 0, dz: 3.2 },
    ],
  },
  {
    id: 'stone_juggle',
    name: '石像压阵',
    hint: '封门石像与巡夜守影轮换压上。',
    monsters: [
      { kind: 'bull', name: '封门石像', levelOffset: 1, elite: true, hpMultiplier: 1.15, damageMultiplier: 1.05, dx: 0, dz: -3.4 },
      { kind: 'ghost', name: '巡夜守影', dx: -2.6, dz: -0.4 },
      { kind: 'ghost', name: '巡夜守影', dx: 2.6, dz: -0.4 },
      { kind: 'ghost', name: '鸣钟随从', dx: -1.4, dz: 2.6 },
      { kind: 'ghost', name: '鸣钟随从', dx: 1.4, dz: 2.6 },
    ],
  },
  {
    id: 'bell_hall',
    name: '钟声旧影',
    hint: '钟台旧影成群，注意分散躲避远程齐射。',
    monsters: [
      { kind: 'demon', name: '未归亲卫', levelOffset: 1, elite: true, hpMultiplier: 1.05, damageMultiplier: 1.02, dx: 0, dz: -3.2 },
      { kind: 'skullGhost', name: '守影卫士', dx: -3, dz: 0.2 },
      { kind: 'skullGhost', name: '守影卫士', dx: 3, dz: 0.2 },
      { kind: 'ghost', name: '鸣钟随从', dx: -1.4, dz: 2.8 },
      { kind: 'ghost', name: '鸣钟随从', dx: 1.4, dz: 2.8 },
    ],
  },
  {
    id: 'twin_guard',
    name: '双卫守门',
    hint: '封门石像与未归亲卫并肩守路，先破石像。',
    monsters: [
      { kind: 'bull', name: '封门石像', levelOffset: 1, elite: true, hpMultiplier: 1.1, damageMultiplier: 1.02, dx: -2.4, dz: -2.2 },
      { kind: 'demon', name: '未归亲卫', levelOffset: 1, elite: true, hpMultiplier: 1.0, damageMultiplier: 1.02, dx: 2.4, dz: -2.2 },
      { kind: 'skullGhost', name: '守影卫士', dx: 0, dz: 1.4 },
      { kind: 'ghost', name: '鸣钟随从', dx: -3.2, dz: 2 },
      { kind: 'ghost', name: '鸣钟随从', dx: 3.2, dz: 2 },
    ],
  },
  {
    id: 'ember_wave',
    name: '余烬连战',
    hint: '两只精锐领阵，清理后排随从再压上。',
    monsters: [
      { kind: 'bull', name: '封门石像', levelOffset: 2, elite: true, hpMultiplier: 1.1, damageMultiplier: 1.04, dx: -2.2, dz: -2.8 },
      { kind: 'demon', name: '未归亲卫', levelOffset: 2, elite: true, hpMultiplier: 1.05, damageMultiplier: 1.04, dx: 2.2, dz: -2.8 },
      { kind: 'skullGhost', name: '守影卫士', dx: -3.4, dz: 1.4 },
      { kind: 'skullGhost', name: '守影卫士', dx: 3.4, dz: 1.4 },
      { kind: 'ghost', name: '鸣钟随从', dx: 0, dz: 3 },
      { kind: 'ghost', name: '鸣钟随从', dx: 0, dz: 0.4 },
    ],
  },
  {
    id: 'general_drill',
    name: '守将试演',
    hint: '未归亲卫带领精锐守影，先断后排再围杀亲卫。',
    monsters: [
      { kind: 'demon', name: '未归亲卫', levelOffset: 2, elite: true, hpMultiplier: 1.1, damageMultiplier: 1.05, dx: 0, dz: -3.2 },
      { kind: 'skullGhost', name: '精锐守影', levelOffset: 2, elite: true, hpMultiplier: 0.9, damageMultiplier: 1, dx: -2.8, dz: -0.6 },
      { kind: 'ghost', name: '鸣钟随从', dx: 2.8, dz: -0.6 },
      { kind: 'ghost', name: '鸣钟随从', dx: -1.6, dz: 2.6 },
      { kind: 'ghost', name: '鸣钟随从', dx: 1.6, dz: 2.6 },
    ],
  },
  {
    id: 'mirror_pack',
    name: '镜影幻群',
    hint: '石像与守影从三面围上来，留好退路。',
    monsters: [
      { kind: 'bull', name: '镜影石像', levelOffset: 1, elite: true, hpMultiplier: 1.05, damageMultiplier: 1.02, dx: 0, dz: -3.4 },
      { kind: 'bull', name: '镜影石像', levelOffset: 1, hpMultiplier: 0.9, damageMultiplier: 0.95, dx: 0, dz: 3.4 },
      { kind: 'skullGhost', name: '镜影卫士', dx: -3.4, dz: 0 },
      { kind: 'skullGhost', name: '镜影卫士', dx: 3.4, dz: 0 },
      { kind: 'ghost', name: '镜影随从', dx: -1.8, dz: 1.8 },
      { kind: 'ghost', name: '镜影随从', dx: 1.8, dz: 1.8 },
    ],
  },
  {
    id: 'old_gate',
    name: '旧门残阵',
    hint: '双精锐守住旧门，分头引开再集火。',
    monsters: [
      { kind: 'bull', name: '封门石像', levelOffset: 2, elite: true, hpMultiplier: 1.12, damageMultiplier: 1.04, dx: -2.4, dz: -2.4 },
      { kind: 'demon', name: '未归亲卫', levelOffset: 2, elite: true, hpMultiplier: 1.08, damageMultiplier: 1.06, dx: 2.4, dz: -2.4 },
      { kind: 'skullGhost', name: '守影卫士', dx: -2, dz: 2.2 },
      { kind: 'skullGhost', name: '守影卫士', dx: 2, dz: 2.2 },
      { kind: 'ghost', name: '鸣钟随从', dx: 0, dz: 3.4 },
    ],
  },
];

export function rogueEncounterDef(id: string): RogueEncounterDef {
  return ROGUE_ENCOUNTERS.find(def => def.id === id) ?? ROGUE_ENCOUNTERS[0];
}

export const ROGUE = {
  id: 'shixi_mirror',
  name: '石溪遗境·百相戏台',
  subtitle: '1–4 人随机演练副本：随机戏台、小怪群与终幕首领，每幕清场三选一戏签；没有属性奖励，只解锁无属性的光影幻化。',
  mapPoint: { x: 249, z: 362 },
  partySize: 4,
  minLevel: 12,
  totalStages: 6,
  battleStages: 5,
  /** 15 分钟限时；合适等级流程约 10–15 分钟，高等级角色可以更快通关。 */
  timeLimitMs: 15 * 60_000,
  firstStageDelayMs: 1_600,
  nextStageDelayMs: 3_000,
  draftTimeoutMs: 30_000,
  reviveDelayMs: 8_000,
  returnDelayMs: 4_600,
  victoryDelayMs: 10_000,
  bossHp: 6_200,
  bossDamageFactor: 0.95,
  bossSkillIntervalMs: 6_500,
  bossShieldThreshold: 0.55,
  draftChoices: 3,
  recordSize: 8,
  /** 1–4 人的人数缩放；六幕流程比未归之门短，首领和一波怪的血量相应压低。 */
  partyHpScale: [0.55, 2.6, 4.4, 6.2] as const,
  partyDamageScale: [0.62, 0.84, 0.94, 1.04] as const,
  /** 进入每个戏台时的四名成员站位偏移。 */
  entrySlots: [
    { x: 0, z: 2.8 }, { x: -2.2, z: 1.4 }, { x: 2.2, z: 1.4 }, { x: 0, z: 4.1 },
  ] as const,
} as const;

export function roguePartyCount(members: number): number {
  return Math.max(1, Math.min(4, Math.floor(members)));
}

export function roguePartyHpScale(members: number): number {
  return ROGUE.partyHpScale[roguePartyCount(members) - 1];
}

export function roguePartyDamageScale(members: number): number {
  return ROGUE.partyDamageScale[roguePartyCount(members) - 1];
}

export function rogueBossDef(index: number): DungeonBossDef {
  return DUNGEON_BOSSES[Math.max(0, Math.min(DUNGEON_BOSSES.length - 1, index))];
}

export type RoguePhase = 'battle' | 'draft' | 'boss' | 'cleared' | 'failed';

export interface RogueSessionView {
  id: number;
  phase: RoguePhase;
  stage: number;
  totalStages: number;
  stageTitle: string;
  stageHint: string;
  remainingMs: number;
  elapsedMs: number;
  members: DungeonMemberView[];
  boons: { id: RogueBoonId; name: string; count: number }[];
  lives: number;
  choices: RogueChoiceView[];
  /** 三选一戏签的自动选择倒计时；只在 draft 阶段带上。 */
  draftInMs?: number;
  boss?: RogueBossView;
  notice?: string;
  reward?: RogueRewardView;
  reason?: string;
  returnInMs?: number;
}

export interface RogueChoiceView {
  id: RogueBoonId;
  name: string;
  desc: string;
}

export interface RogueBossView {
  id: number;
  name: string;
  hp: number;
  maxHp: number;
  shielded: boolean;
  adds: number;
}

export interface RogueRewardView {
  cosmeticId?: string;
  name?: string;
  desc?: string;
  allOwned?: boolean;
}

export interface RogueRecord {
  names: string;
  elapsedMs: number;
  at: number;
}

export interface RogueOption {
  ok: boolean;
  problem?: RogueErrorReason;
}

export interface RogueCosmeticView {
  unlocked: string[];
  weapon?: string;
  body?: string;
}

export interface RogueInfo {
  partySize: number;
  inParty: boolean;
  leader: boolean;
  option: RogueOption;
  session?: RogueSessionView;
  records: RogueRecord[];
  cosmetics: RogueCosmeticView;
  /** 仅随本次消息带上：进入或返回后的落点。 */
  teleport?: Point;
}

/** 通关奖励候选：优先挑所有成员都未拥有的，其次挑至少一人未拥有的。 */
export function pickRogueReward(candidates: readonly CosmeticDef[], ownedByMember: readonly (readonly string[])[]): CosmeticDef | null {
  if (!candidates.length || !ownedByMember.length) return null;
  const missingEverywhere = candidates.filter(def => ownedByMember.every(list => !list.includes(def.id)));
  if (missingEverywhere.length) return missingEverywhere[Math.floor(Math.random() * missingEverywhere.length)];
  const missingSomewhere = candidates.filter(def => ownedByMember.some(list => !list.includes(def.id)));
  if (missingSomewhere.length) return missingSomewhere[Math.floor(Math.random() * missingSomewhere.length)];
  return null;
}
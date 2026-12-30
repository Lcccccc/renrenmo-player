import type { CharacterClass } from './classes';
import type { ItemId } from './items';
import type { Point } from './pathfinding';

/**
 * 石溪遗境·未归之门 —— 服务器和客户端共用的副本规则。
 *
 * 这里只放不会变的配置、文案和纯函数；进入次数、波次状态、首领脚本和掉落
 * 仍由服务端权威计算。客户端只根据 `dungeonState` 展示。
 */
export const DUNGEON_DIFFICULTIES = ['normal', 'hard'] as const;
export type DungeonDifficulty = (typeof DUNGEON_DIFFICULTIES)[number];

export const DUNGEON_ERROR_REASONS = [
  'inTrial', 'notInTrial', 'dead', 'busy', 'notLeader', 'levelTooLow',
  'attemptsExhausted', 'partyTooLarge', 'partyMemberIneligible', 'ended',
] as const;
export type DungeonErrorReason = (typeof DUNGEON_ERROR_REASONS)[number];

export const DUNGEON_ERRORS: Readonly<Record<DungeonErrorReason, string>> = {
  inTrial: '你已经在副本中，无法重复进入。',
  notInTrial: '你当前不在副本中。',
  dead: '倒地状态下无法进行这个操作。',
  busy: '当前正在传送、读条或处理其他事务，请稍后再试。',
  notLeader: '组队时只有队长可以开启副本。',
  levelTooLow: '等级不足，无法进入这个难度。',
  attemptsExhausted: '今日副本次数已经用完。',
  partyTooLarge: '队伍人数超过副本上限（最多 4 人）。',
  partyMemberIneligible: '队伍中有成员在线状态、位置、等级或次数不满足进入条件。',
  ended: '本次副本已经结束。',
};

/** 石溪遗境旧村址在地图上的位置；真正开战在旧村周边开阔地。 */
export const DUNGEON_MAP_POINT = { x: 249, z: 362 } as const;

const DUNGEON_ENTRY = { x: 263, z: 346 } as const;

/**
 * 副本沿旧村东侧、南侧再绕回北侧：前庭 → 东侧校场 → 北侧钟台 → 旧门石台 →
 * 西侧旧地 → 南侧高台 → 封门石台 → 钟台旧庭 → 未归之门（最终首领）。
 * 房间中心和半径都取自世界地图上可站立的开阔地，整体范围约为上一版的三倍。
 */
export const DUNGEON_ROOMS = [
  { id: 'forecourt', name: '前庭·残灯古道', center: { x: 285, z: 345 }, radius: 8, moveRadius: 8.8 },
  { id: 'drill', name: '东侧校场', center: { x: 297, z: 356 }, radius: 8, moveRadius: 8.8 },
  { id: 'bell', name: '北侧钟台', center: { x: 297, z: 372 }, radius: 8, moveRadius: 8.8 },
  { id: 'gate', name: '旧门石台', center: { x: 276, z: 380 }, radius: 8, moveRadius: 8.8 },
  { id: 'camp', name: '西侧旧地', center: { x: 250, z: 392 }, radius: 8, moveRadius: 8.8 },
  { id: 'high', name: '南侧高台', center: { x: 268, z: 412 }, radius: 8, moveRadius: 8.8 },
  { id: 'seal', name: '封门石台', center: { x: 290, z: 416 }, radius: 11, moveRadius: 12 },
  { id: 'oldbell', name: '钟台旧庭', center: { x: 240, z: 384 }, radius: 12, moveRadius: 13 },
  { id: 'boss', name: '未归之门', center: { x: 262, z: 304 }, radius: 13, moveRadius: 14 },
] as const;

/** 最终首领的场地；旧调用仍以这里作为最终决战中心。 */
export const DUNGEON_ARENA = {
  center: DUNGEON_ROOMS[8].center,
  entry: DUNGEON_ENTRY,
  radius: DUNGEON_ROOMS[8].radius,
  moveRadius: DUNGEON_ROOMS[8].moveRadius,
} as const;

const DUNGEON_ROUTE: readonly Point[] = [
  DUNGEON_ENTRY,
  ...DUNGEON_ROOMS.map(room => room.center),
];

function distanceToSegment(x: number, z: number, a: Point, b: Point): number {
  const dx = b.x - a.x, dz = b.z - a.z;
  const len2 = dx * dx + dz * dz;
  if (len2 <= 0) return Math.hypot(x - a.x, z - a.z);
  const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
  return Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t));
}

/** 副本内普通移动的落点必须位于入口、某个房间或房间之间的走廊上。 */
export function dungeonAllowsPoint(x: number, z: number): boolean {
  if (Math.hypot(x - DUNGEON_ENTRY.x, z - DUNGEON_ENTRY.z) <= 3.5) return true;
  for (const room of DUNGEON_ROOMS) {
    if (Math.hypot(x - room.center.x, z - room.center.z) <= room.moveRadius) return true;
  }
  for (let i = 0; i < DUNGEON_ROUTE.length - 1; i++) {
    if (distanceToSegment(x, z, DUNGEON_ROUTE[i], DUNGEON_ROUTE[i + 1]) <= 2.4) return true;
  }
  return false;
}

export const DUNGEON = {
  id: 'shixi_gate',
  name: '石溪遗境·未归之门',
  subtitle: '重返石溪旧村，穿过六处守军旧地，连破三位未归首领，取回第一枚桥印的回响。',
  mapPoint: DUNGEON_MAP_POINT,
  arena: DUNGEON_ARENA,
  partySize: 4,
  /** 25 分钟限时：18–20 级四人普通约 15 分钟，高等级溢出或挑战难度也能留出余量。 */
  timeLimitMs: 25 * 60_000,
  waveIntervalMs: 3_000,
  bossIntervalMs: 4_500,
  firstWaveDelayMs: 1_600,
  reviveDelayMs: 8_000,
  returnDelayMs: 4_600,
  bossVictoryDelayMs: 12_000,
  dailyAttempts: 5,
  recordSize: 8,
  /** 当日第 1/2/3/4/5 次通关的奖励系数；之后固定最低档。 */
  clearScales: [1, 0.85, 0.7, 0.6, 0.5] as const,
  /** 1–4 人时守军与首领生命和伤害的缩放；四人需要多轮技能与走位，不能瞬间融化。 */
  partyHpScale: [0.5, 3.2, 5.6, 9.2] as const,
  partyDamageScale: [0.55, 0.82, 0.94, 1.05] as const,
} as const;

export function dungeonClearScale(clears: number): number {
  const list = DUNGEON.clearScales;
  return list[Math.max(0, Math.min(list.length - 1, Math.floor(clears)))];
}

export function dungeonPartyCount(members: number): number {
  return Math.max(1, Math.min(4, Math.floor(members)));
}

export function dungeonPartyHpScale(members: number): number {
  return DUNGEON.partyHpScale[dungeonPartyCount(members) - 1];
}

export function dungeonPartyDamageScale(members: number): number {
  return DUNGEON.partyDamageScale[dungeonPartyCount(members) - 1];
}

export interface DungeonItemStack {
  item: ItemId;
  count: number;
}

export interface DungeonDifficultyDef {
  id: DungeonDifficulty;
  name: string;
  tagline: string;
  minLevel: number;
  hpMultiplier: number;
  damageMultiplier: number;
  rewardMultiplier: number;
  /** 最终首领的基础生命；前两位首领按各自 hpFactor 折算。 */
  bossHp: number;
  /** 首领普攻在自身等级基础伤害上再乘的系数。 */
  bossDamageFactor: number;
  bossSkillIntervalMs: number;
  phase2SkillIntervalMs: number;
  phase3SkillIntervalMs: number;
  gold: number;
  xp: number;
  /** 通关后直接发到每个人行囊的奖励（受当日通关次数系数影响）。 */
  rewardItems: readonly DungeonItemStack[];
  /** 最终首领倒下时额外掉在地上的队伍奖励，带副本归属与队伍分配模式。 */
  groundDrops: readonly DungeonItemStack[];
}

export const DUNGEON_DIFFICULTY_DEFS: Readonly<Record<DungeonDifficulty, DungeonDifficultyDef>> = {
  normal: {
    id: 'normal',
    name: '普通',
    tagline: '适合 16–20 级、1–4 人沿旧村推进六处守军旧地并连战三位首领；合适等级四人约 15 分钟。',
    minLevel: 12,
    hpMultiplier: 1,
    damageMultiplier: 1,
    rewardMultiplier: 1,
    bossHp: 9_000,
    bossDamageFactor: 0.95,
    bossSkillIntervalMs: 8_000,
    phase2SkillIntervalMs: 6_200,
    phase3SkillIntervalMs: 5_200,
    gold: 120,
    xp: 700,
    rewardItems: [
      { item: 'battle_sigil', count: 2 },
      { item: 'guard_bone', count: 2 },
      { item: 'rift_crystal', count: 1 },
      { item: 'teleport_sigil', count: 1 },
    ],
    groundDrops: [
      { item: 'guard_bone', count: 1 },
      { item: 'rift_crystal', count: 1 },
    ],
  },
  hard: {
    id: 'hard',
    name: '挑战',
    tagline: '最低 22 级，推荐 28–30 级四人协作；守军更厚、首领更痛，技能间隔更短，约 15 分钟。',
    minLevel: 22,
    hpMultiplier: 1.6,
    damageMultiplier: 1.22,
    rewardMultiplier: 1.6,
    bossHp: 17_000,
    bossDamageFactor: 1.7,
    bossSkillIntervalMs: 7_200,
    phase2SkillIntervalMs: 5_600,
    phase3SkillIntervalMs: 4_700,
    gold: 220,
    xp: 1_100,
    rewardItems: [
      { item: 'battle_sigil', count: 3 },
      { item: 'guard_bone', count: 3 },
      { item: 'rift_crystal', count: 2 },
      { item: 'teleport_sigil', count: 1 },
      { item: 'refined_iron', count: 1 },
    ],
    groundDrops: [
      { item: 'guard_bone', count: 2 },
      { item: 'rift_crystal', count: 2 },
      { item: 'refined_iron', count: 1 },
    ],
  },
};

export interface DungeonWaveMonster {
  kind: 'skullGhost' | 'ghost' | 'bull' | 'demon';
  name: string;
  level: number;
  elite?: boolean;
  hpMultiplier?: number;
  damageMultiplier?: number;
  point: Point;
}

export interface DungeonWaveDef {
  name: string;
  hint: string;
  monsters: readonly DungeonWaveMonster[];
}

/** 六处守军旧地依次刷新；清空全部守军后按顺序挑战三位首领。 */
export const DUNGEON_WAVES: readonly DungeonWaveDef[] = [
  {
    name: '第一波 · 巡夜旧部',
    hint: '前庭的守夜校尉带着守影卫士与鸣钟随从，先集火校尉。',
    monsters: [
      { kind: 'skullGhost', name: '守夜校尉', level: 18, elite: true, hpMultiplier: 1.15, damageMultiplier: 1.1, point: { x: 285, z: 349.5 } },
      { kind: 'skullGhost', name: '守影卫士', level: 18, point: { x: 280.5, z: 345 } },
      { kind: 'skullGhost', name: '守影卫士', level: 18, point: { x: 289.5, z: 345 } },
      { kind: 'ghost', name: '鸣钟随从', level: 18, point: { x: 280.5, z: 349 } },
    ],
  },
  {
    name: '第二波 · 封门石像',
    hint: '东侧校场的封门石像挡在正面，巡夜守影与鸣钟随从会从两翼包抄。',
    monsters: [
      { kind: 'bull', name: '封门石像', level: 19, elite: true, hpMultiplier: 1.25, damageMultiplier: 1.08, point: { x: 292, z: 356 } },
      { kind: 'ghost', name: '巡夜守影', level: 19, point: { x: 294, z: 351 } },
      { kind: 'ghost', name: '巡夜守影', level: 19, point: { x: 302, z: 356 } },
      { kind: 'ghost', name: '鸣钟随从', level: 19, point: { x: 301, z: 361 } },
      { kind: 'ghost', name: '鸣钟随从', level: 19, point: { x: 292, z: 361 } },
    ],
  },
  {
    name: '第三波 · 未归亲卫',
    hint: '北侧钟台由未归亲卫压阵，两名守影卫士守住两侧台阶。',
    monsters: [
      { kind: 'demon', name: '未归亲卫', level: 20, elite: true, hpMultiplier: 1.15, damageMultiplier: 1.05, point: { x: 297, z: 377 } },
      { kind: 'skullGhost', name: '守影卫士', level: 19, point: { x: 292, z: 372 } },
      { kind: 'skullGhost', name: '守影卫士', level: 19, point: { x: 302, z: 372 } },
      { kind: 'ghost', name: '鸣钟随从', level: 19, point: { x: 292, z: 368 } },
    ],
  },
  {
    name: '第四波 · 旧门残阵',
    hint: '旧门石台由封门石像与未归亲卫共同把守，先破石像，再清理两侧守影与鸣钟随从。',
    monsters: [
      { kind: 'bull', name: '封门石像', level: 20, elite: true, hpMultiplier: 1.05, damageMultiplier: 1, point: { x: 276, z: 384 } },
      { kind: 'demon', name: '未归亲卫', level: 20, elite: true, hpMultiplier: 0.95, damageMultiplier: 0.95, point: { x: 271, z: 380 } },
      { kind: 'skullGhost', name: '守影卫士', level: 20, point: { x: 282, z: 380 } },
      { kind: 'skullGhost', name: '守影卫士', level: 20, point: { x: 271, z: 374 } },
      { kind: 'ghost', name: '鸣钟随从', level: 20, point: { x: 282, z: 374 } },
    ],
  },
  {
    name: '第五波 · 西侧伏兵',
    hint: '西侧旧地的伏兵由未归亲卫和封门石像带队，鸣钟随从会从后排压上来。',
    monsters: [
      { kind: 'demon', name: '未归亲卫', level: 21, elite: true, hpMultiplier: 1.1, damageMultiplier: 1.05, point: { x: 250, z: 396 } },
      { kind: 'bull', name: '封门石像', level: 21, elite: true, hpMultiplier: 1.05, damageMultiplier: 1, point: { x: 250, z: 388 } },
      { kind: 'skullGhost', name: '守影卫士', level: 21, point: { x: 246, z: 392 } },
      { kind: 'skullGhost', name: '守影卫士', level: 21, point: { x: 254, z: 392 } },
      { kind: 'ghost', name: '鸣钟随从', level: 21, point: { x: 246, z: 396 } },
      { kind: 'ghost', name: '鸣钟随从', level: 21, point: { x: 254, z: 396 } },
    ],
  },
  {
    name: '第六波 · 南侧残阵',
    hint: '南侧高台是守军旧阵的最后一道防线，两只精锐并肩压阵，清理后排随从再靠近首领。',
    monsters: [
      { kind: 'bull', name: '封门石像', level: 22, elite: true, hpMultiplier: 1.1, damageMultiplier: 1.05, point: { x: 268, z: 417 } },
      { kind: 'demon', name: '未归亲卫', level: 22, elite: true, hpMultiplier: 1.1, damageMultiplier: 1.05, point: { x: 268, z: 406 } },
      { kind: 'skullGhost', name: '守影卫士', level: 22, point: { x: 263, z: 412 } },
      { kind: 'skullGhost', name: '守影卫士', level: 22, point: { x: 273, z: 412 } },
      { kind: 'skullGhost', name: '守影卫士', level: 22, point: { x: 263, z: 407 } },
      { kind: 'ghost', name: '鸣钟随从', level: 22, point: { x: 273, z: 407 } },
      { kind: 'ghost', name: '鸣钟随从', level: 22, point: { x: 268, z: 412 } },
    ],
  },
];

export interface DungeonPrompt {
  name: string;
  warningMs: number;
  radius?: number;
  range?: number;
  halfAngle?: number;
  multiplier: number;
}

export type DungeonBossSkill = 'slam' | 'breath' | 'chains' | 'summon';

export interface DungeonBossDef {
  id: string;
  name: string;
  kind: 'skullGhost' | 'bull' | 'demon';
  level: number;
  /** 对应 DUNGEON_ROOMS 下标。 */
  room: number;
  point: Point;
  aggroRadius: number;
  /** 相对难度基础 bossHp / bossDamageFactor 的倍率。 */
  hpFactor: number;
  damageFactor: number;
  /** 相对难度首领技能间隔的倍率，越小出招越快。 */
  skillIntervalFactor: number;
  skillSequence: readonly DungeonBossSkill[];
  skills: {
    slam: DungeonPrompt;
    breath: DungeonPrompt;
    chains: DungeonPrompt & { soloMultiplier: number; shareTotalMultiplier: number; minPerTarget: number; stunMs: number };
    summon: DungeonPrompt;
  };
  /** 首领血量首次跌破这些比例时进入护盾召唤阶段。 */
  shieldThresholds: readonly number[];
  phase2Adds: readonly DungeonWaveMonster[];
  phase3Adds: readonly DungeonWaveMonster[];
}

/**
 * 三位首领按顺序登场，等级、生命权重、伤害和出招节奏逐级提高：
 * 封门石将（20 级，1 次护盾）→ 钟台旧将（22 级，2 次护盾）→ 未归守将（24 级，最终壁垒）。
 */
export const DUNGEON_BOSSES: readonly DungeonBossDef[] = [
  {
    id: 'seal_stone',
    name: '封门石将·残影',
    kind: 'bull',
    level: 20,
    room: 6,
    point: { x: 290, z: 416 },
    aggroRadius: 16,
    hpFactor: 0.55,
    damageFactor: 0.82,
    skillIntervalFactor: 1.15,
    skillSequence: ['slam', 'breath', 'slam', 'chains'],
    skills: {
      slam: { name: '裂地重斩', warningMs: 1_250, radius: 5, multiplier: 1.55 },
      breath: { name: '灰潮冲击', warningMs: 1_350, range: 10, halfAngle: Math.PI / 5.5, multiplier: 1.25 },
      chains: {
        name: '锁魂链', warningMs: 1_650, radius: 3.8, multiplier: 1,
        soloMultiplier: 2, shareTotalMultiplier: 2.5, minPerTarget: 0.6, stunMs: 1_400,
      },
      summon: { name: '封门壁垒', warningMs: 1_250, radius: 6, multiplier: 0 },
    },
    shieldThresholds: [0.5],
    phase2Adds: [
      { kind: 'bull', name: '封门石卫', level: 19, hpMultiplier: 0.7, damageMultiplier: 0.6, point: { x: 285, z: 416 } },
      { kind: 'bull', name: '封门石卫', level: 19, hpMultiplier: 0.7, damageMultiplier: 0.6, point: { x: 295, z: 416 } },
    ],
    phase3Adds: [],
  },
  {
    id: 'old_bell',
    name: '钟台旧将·残影',
    kind: 'demon',
    level: 22,
    room: 7,
    point: { x: 240, z: 384 },
    aggroRadius: 16,
    hpFactor: 0.8,
    damageFactor: 0.93,
    skillIntervalFactor: 1,
    skillSequence: ['breath', 'chains', 'slam', 'breath', 'slam', 'chains'],
    skills: {
      slam: { name: '裂地重斩', warningMs: 1_150, radius: 5.5, multiplier: 1.75 },
      breath: { name: '灰潮冲击', warningMs: 1_250, range: 12, halfAngle: Math.PI / 5, multiplier: 1.35 },
      chains: {
        name: '锁魂链', warningMs: 1_550, radius: 4.1, multiplier: 1,
        soloMultiplier: 2.25, shareTotalMultiplier: 2.75, minPerTarget: 0.65, stunMs: 1_550,
      },
      summon: { name: '钟台壁垒', warningMs: 1_200, radius: 6, multiplier: 0 },
    },
    shieldThresholds: [0.62, 0.28],
    phase2Adds: [
      { kind: 'skullGhost', name: '钟台守卫', level: 21, hpMultiplier: 0.8, damageMultiplier: 0.62, point: { x: 235, z: 386 } },
      { kind: 'skullGhost', name: '钟台守卫', level: 21, hpMultiplier: 0.8, damageMultiplier: 0.62, point: { x: 245, z: 386 } },
    ],
    phase3Adds: [
      { kind: 'demon', name: '未归亲卫', level: 22, elite: true, hpMultiplier: 0.85, damageMultiplier: 0.62, point: { x: 235, z: 381 } },
      { kind: 'ghost', name: '鸣钟随从', level: 21, hpMultiplier: 0.8, damageMultiplier: 0.62, point: { x: 245, z: 381 } },
      { kind: 'ghost', name: '鸣钟随从', level: 21, hpMultiplier: 0.8, damageMultiplier: 0.62, point: { x: 240, z: 390 } },
    ],
  },
  {
    id: 'unreturned_general',
    name: '未归守将·残影',
    kind: 'skullGhost',
    level: 24,
    room: 8,
    point: DUNGEON_ARENA.center,
    aggroRadius: 16,
    hpFactor: 1,
    damageFactor: 1,
    skillIntervalFactor: 0.92,
    skillSequence: ['slam', 'breath', 'chains', 'breath', 'slam', 'chains'],
    skills: {
      slam: { name: '裂地重斩', warningMs: 1_200, radius: 5.2, multiplier: 1.7 },
      breath: { name: '灰潮冲击', warningMs: 1_300, range: 11, halfAngle: Math.PI / 5, multiplier: 1.35 },
      chains: {
        name: '锁魂链', warningMs: 1_600, radius: 4, multiplier: 1,
        soloMultiplier: 2.2, shareTotalMultiplier: 2.7, minPerTarget: 0.65, stunMs: 1_500,
      },
      summon: { name: '守门壁垒', warningMs: 1_200, radius: 6, multiplier: 0 },
    },
    shieldThresholds: [0.66, 0.33],
    phase2Adds: [
      { kind: 'skullGhost', name: '守门护卫', level: 22, hpMultiplier: 0.8, damageMultiplier: 0.65, point: { x: 256, z: 304 } },
      { kind: 'skullGhost', name: '守门护卫', level: 22, hpMultiplier: 0.8, damageMultiplier: 0.65, point: { x: 268, z: 304 } },
    ],
    phase3Adds: [
      { kind: 'demon', name: '未归亲卫', level: 23, elite: true, hpMultiplier: 0.9, damageMultiplier: 0.65, point: { x: 256, z: 309 } },
      { kind: 'ghost', name: '鸣钟随从', level: 22, hpMultiplier: 0.8, damageMultiplier: 0.65, point: { x: 268, z: 309 } },
      { kind: 'ghost', name: '鸣钟随从', level: 22, hpMultiplier: 0.8, damageMultiplier: 0.65, point: { x: 262, z: 298 } },
    ],
  },
];

/** 兼容旧调用：最终首领。 */
export const DUNGEON_BOSS = DUNGEON_BOSSES[DUNGEON_BOSSES.length - 1];

export function dungeonBossSkillText(skill: string, targetName?: string, bossName = DUNGEON_BOSS.name): string {
  if (skill === 'slam') return `${bossName}抬起残刃：裂地重斩！离开脚下赤红区域。`;
  if (skill === 'breath') return `${bossName}：灰潮冲击！向两侧或背后走位。`;
  if (skill === 'chains') return targetName
    ? `${bossName}的锁魂链锁定 ${targetName}：靠近队友分摊伤害，单人承受会重伤并眩晕！`
    : `${bossName}的锁魂链即将落下：靠近队友分摊伤害！`;
  if (skill === 'summon') return `${bossName}呼唤守门亲卫，壁垒正在升起！`;
  return `${bossName}正在准备下一击。`;
}

export function dungeonRewardFor(difficulty: DungeonDifficulty, clears: number): DungeonRewardView {
  const def = DUNGEON_DIFFICULTY_DEFS[difficulty];
  const scale = dungeonClearScale(clears);
  return {
    gold: Math.max(1, Math.round(def.gold * scale)),
    xp: Math.max(1, Math.round(def.xp * scale)),
    scale,
    items: def.rewardItems.map(({ item, count }) => ({ item, count: Math.max(1, Math.round(count * scale)) })),
  };
}

export interface DungeonRewardView {
  gold: number;
  xp: number;
  /** 当日通关次数对应的奖励系数。 */
  scale: number;
  items: DungeonItemStack[];
}

export interface DungeonMemberView {
  name: string;
  level: number;
  classId: CharacterClass;
  dead: boolean;
  online: boolean;
  leader?: boolean;
}

export interface DungeonBossView {
  id: number;
  name: string;
  hp: number;
  maxHp: number;
  /** 当前阶段：1 起手，2/3 为护盾阶段。 */
  phase: 1 | 2 | 3;
  maxPhase: 2 | 3;
  /** 第几位首领与首领总数（从 1 开始）。 */
  index: number;
  total: number;
  shielded: boolean;
  adds: number;
}

export interface DungeonSessionView {
  id: number;
  difficulty: DungeonDifficulty;
  difficultyName: string;
  phase: 'waves' | 'boss' | 'cleared' | 'failed';
  wave: number;
  totalWaves: number;
  waveName: string;
  waveHint: string;
  remainingMs: number;
  elapsedMs: number;
  members: DungeonMemberView[];
  boss?: DungeonBossView;
  notice?: string;
  reward?: DungeonRewardView;
  reason?: string;
  returnInMs?: number;
}

export interface DungeonRecord {
  difficulty: DungeonDifficulty;
  names: string;
  elapsedMs: number;
  at: number;
}

export interface DungeonOption {
  ok: boolean;
  problem?: DungeonErrorReason;
}

export interface DungeonInfo {
  partySize: number;
  inParty: boolean;
  leader: boolean;
  day: { attempts: number; clears: number; limit: number; scale: number };
  options: Record<DungeonDifficulty, DungeonOption>;
  session?: DungeonSessionView;
  records: DungeonRecord[];
  /** 仅随本次消息带上：进入或返回后的落点，客户端据此摆放本人。 */
  teleport?: Point;
}

export function isDungeonDifficulty(value: unknown): value is DungeonDifficulty {
  return typeof value === 'string' && (DUNGEON_DIFFICULTIES as readonly string[]).includes(value);
}
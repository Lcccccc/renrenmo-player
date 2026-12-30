import { describe, expect, it } from 'vitest';
import {
  DUNGEON, DUNGEON_ARENA, DUNGEON_BOSS, DUNGEON_BOSSES, DUNGEON_DIFFICULTY_DEFS, DUNGEON_WAVES,
  MAX_TOTAL_XP, defaultAppearance, dungeonPartyDamageScale, dungeonPartyHpScale,
  emptyMap, monsterDamage, dungeonRewardFor,
} from '@mmo/shared';
import type { DungeonInfo, DungeonSessionView, ServerMsg } from '@mmo/shared';
import type { Drop, Monster, Player } from '../src/entity';
import { World } from '../src/world';
import { TICK_MS } from '@mmo/shared';

interface TestSession {
  id: number;
  phase: 'waves' | 'boss' | 'cleared' | 'failed';
  nextSpawnAt: number;
  waveIndex: number;
  bossIndex: number;
  bossId?: number;
  bossStage: 1 | 2 | 3;
  shieldBrokenStage: number;
  pendingSummon: 2 | 3 | null;
  shieldAdds: Set<number>;
  skillStep: number;
  nextSkillAt: number;
}

function getSession(world: World, trialId: number): TestSession {
  return (world as unknown as { dungeons: { sessions: Map<number, TestSession> } }).dungeons.sessions.get(trialId)!;
}

interface Who { id: number; p: Player; messages: ServerMsg[] }

function setup() {
  const world = new World(emptyMap(512), () => 0.5);
  const players = (world as unknown as { players: Map<number, Player> }).players;
  const add = (name: string, x: number = DUNGEON_ARENA.entry.x, z: number = DUNGEON_ARENA.entry.z + 1): Who => {
    const messages: ServerMsg[] = [];
    const id = world.join(name, { send: m => messages.push(m) }, 0, { x, z }, 100, {}, null,
      { characterId: players.size + 1, faction: 'stonewatch', appearance: defaultAppearance('male'), xp: MAX_TOTAL_XP });
    const p = players.get(id)!;
    p.maxHp = 100_000; p.hp = 100_000;
    return { id, p, messages };
  };
  const party = (leader: Who, ...others: Who[]) => {
    world.party(leader.id, { t: 'partyCreate' }, 0);
    for (const other of others) {
      world.party(leader.id, { t: 'partyInvite', targetId: other.id }, 0);
      const invite = other.messages.find(m => m.t === 'partyInvite');
      if (invite?.t !== 'partyInvite') throw new Error('missing invite');
      world.party(other.id, { t: 'partyReply', inviteId: invite.invitation.inviteId, accept: true }, 0);
    }
  };
  const tick = (now: number) => world.tick(now);
  const advance = (from: number, to: number, step = TICK_MS) => {
    let now = from;
    while (now < to) { now = Math.min(to, now + step); tick(now); }
    return now;
  };
  return { world, add, party, tick, advance };
}

const infos = (messages: ServerMsg[]) => messages.flatMap(m => m.t === 'dungeonState' ? [m.info] : []);
const lastInfo = (messages: ServerMsg[]): DungeonInfo | undefined => infos(messages).at(-1);
const sessionOf = (messages: ServerMsg[]): DungeonSessionView | undefined => lastInfo(messages)?.session;
const errors = (messages: ServerMsg[]) => messages.flatMap(m => m.t === 'dungeonError' ? [m.reason] : []);

function trialMonsters(world: World, trialId: number): Monster[] {
  return [...(world as unknown as { monstersById: Map<number, Monster> }).monstersById.values()]
    .filter(m => m.trialId === trialId && m.inWorld && !m.dead);
}

function trialDrops(world: World, trialId: number): Drop[] {
  return [...(world as unknown as { drops: Map<number, Drop> }).drops.values()]
    .filter(d => d.trialId === trialId);
}

function killAll(world: World, who: Who, monsters: Monster[], now: number) {
  for (const m of monsters) (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(m, who.p, now);
}

function clearWave(world: World, who: Who, sessionId: number, from: number): number {
  let now = from + TICK_MS;
  world.tick(now);
  killAll(world, who, trialMonsters(world, sessionId), now);
  now += TICK_MS;
  world.tick(now);
  return now;
}

function bagCount(p: Player, item: string): number {
  let total = 0;
  for (const slot of p.bag.slots) if (slot?.item === item) total += slot.count;
  return total;
}

function prepareCast(world: World, who: Who, boss: Monster, session: TestSession, skillIndex: number, now: number) {
  session.skillStep = skillIndex;
  session.nextSkillAt = 0;
  boss.ai = 'chase';
  boss.targetId = who.p.id;
  boss.bossCast = null;
  boss.trialShield = false;
  world.dungeons.tick(now);
  expect(boss.bossCast, '首领应当开始读条').toBeDefined();
  return boss.bossCast!.resolvesAt;
}

function killOne(world: World, who: Who, monster: Monster, now: number) {
  (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(monster, who.p, now);
}

/** 进入副本并清完六波，依次击败前面的首领，返回指定首领出场时的时间、实体和会话。 */
function reachBoss(world: World, who: Who, starter: Who, now: number, difficulty: 'normal' | 'hard' = 'normal', targetIndex = DUNGEON_BOSSES.length - 1) {
  if (starter.p.trialId === undefined) world.dungeons.enter(starter.id, difficulty, now);
  const sessionId = starter.p.trialId!;
  expect(sessionId).toBeGreaterThan(0);
  let session = getSession(world, sessionId);
  while (session.waveIndex < DUNGEON_WAVES.length) {
    now = Math.max(now, session.nextSpawnAt) + TICK_MS;
    world.tick(now);
    expect(trialMonsters(world, sessionId).length).toBe(DUNGEON_WAVES[session.waveIndex].monsters.length);
    now = clearWave(world, who, sessionId, now);
    session = getSession(world, sessionId);
  }
  while (true) {
    if (session.bossId === undefined) {
      now = Math.max(now, session.nextSpawnAt) + TICK_MS;
      world.tick(now);
      session = getSession(world, sessionId);
    }
    if (session.bossIndex >= targetIndex) break;
    const current = (world as unknown as { monstersById: Map<number, Monster> }).monstersById.get(session.bossId!)!;
    expect(current).toBeDefined();
    killOne(world, who, current, now);
    now += TICK_MS;
    world.tick(now);
    session = getSession(world, sessionId);
  }
  const bossId = session.bossId!;
  const boss = (world as unknown as { monstersById: Map<number, Monster> }).monstersById.get(bossId)!;
  return { now, sessionId, boss, bossId, session };
}

describe('石溪遗境·未归之门 服务端', () => {
  it('单人入口校验、次数扣除与主动离开', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const solo = add('独行者');

    solo.p.level = 10;
    world.dungeons.enter(solo.id, 'hard', t0 + 100);
    expect(errors(solo.messages).at(-1)).toBe('levelTooLow');
    expect(trialMonsters(world, 1)).toHaveLength(0);

    world.dungeons.sync(solo.id);
    expect(lastInfo(solo.messages)?.options.normal).toEqual({ ok: false, problem: 'levelTooLow' });
    solo.p.level = 30;

    const original = { x: solo.p.x, z: solo.p.z };
    world.dungeons.enter(solo.id, 'normal', t0 + 200);
    expect(solo.p.trialId).toBe(1);
    expect(lastInfo(solo.messages)?.session).toMatchObject({ phase: 'waves', wave: 1, totalWaves: 6 });
    expect(lastInfo(solo.messages)?.teleport).toEqual({ x: DUNGEON_ARENA.entry.x, z: DUNGEON_ARENA.entry.z });
    expect(lastInfo(solo.messages)?.day).toMatchObject({ attempts: 1, clears: 0, limit: 5, scale: 1 });
    expect(solo.p.hp).toBe(solo.p.maxHp);

    world.dungeons.enter(solo.id, 'normal', t0 + 300);
    expect(errors(solo.messages).at(-1)).toBe('inTrial');

    world.dungeons.leave(solo.id, t0 + 400);
    expect(solo.p.trialId).toBeUndefined();
    expect(solo.p.x).toBeCloseTo(original.x, 3);
    expect(solo.p.z).toBeCloseTo(original.z, 3);
    expect(lastInfo(solo.messages)?.session).toBeUndefined();
    expect(lastInfo(solo.messages)?.day.attempts).toBe(1);
    expect(world.dungeons.activeCount).toBe(0);

    for (let i = 1; i < DUNGEON.dailyAttempts; i++) {
      world.dungeons.enter(solo.id, 'normal', t0 + 500 + i * 100);
      expect(solo.p.trialId).toBeDefined();
      world.dungeons.leave(solo.id, t0 + 550 + i * 100);
    }
    world.dungeons.enter(solo.id, 'normal', t0 + 5_000);
    expect(errors(solo.messages).at(-1)).toBe('attemptsExhausted');
    expect(solo.p.trialId).toBeUndefined();
    expect(lastInfo(solo.messages)?.day.attempts).toBe(5);
  });

  it('入口距离、倒地与队伍成员资格校验', () => {
    const { world, add, party, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const leader = add('队长');
    const member = add('队员');
    const far = add('远处的人');

    far.p.x = DUNGEON_ARENA.entry.x + 40;
    world.dungeons.enter(far.id, 'normal', t0 + 100);
    expect(errors(far.messages).at(-1)).toBe('busy');

    party(leader, member);
    world.dungeons.enter(member.id, 'normal', t0 + 200);
    expect(errors(member.messages).at(-1)).toBe('notLeader');

    member.p.level = 5;
    world.dungeons.enter(leader.id, 'normal', t0 + 300);
    expect(errors(leader.messages).at(-1)).toBe('partyMemberIneligible');
    member.p.level = 30;

    member.p.x = DUNGEON_ARENA.entry.x + 50;
    world.dungeons.enter(leader.id, 'normal', t0 + 400);
    expect(errors(leader.messages).at(-1)).toBe('partyMemberIneligible');
    member.p.x = DUNGEON_ARENA.entry.x;

    leader.p.dead = true;
    world.dungeons.enter(leader.id, 'normal', t0 + 500);
    expect(errors(leader.messages).at(-1)).toBe('dead');
    leader.p.dead = false;

    world.dungeons.enter(leader.id, 'normal', t0 + 600);
    expect(leader.p.trialId).toBe(member.p.trialId);
    expect(member.p.trialId).toBeDefined();
    expect(sessionOf(leader.messages)?.members).toHaveLength(2);
    expect(sessionOf(leader.messages)?.members.filter(m => m.leader)).toHaveLength(1);
    expect(lastInfo(member.messages)?.options.normal).toEqual({ ok: false, problem: 'inTrial' });
  });

  it('六波精英依次刷新，最终首领按人数缩放生命与伤害', () => {
    const { world, add, party, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const a = add('甲'), b = add('乙');
    party(a, b);
    world.dungeons.enter(a.id, 'normal', t0 + 100);
    const sessionId = a.p.trialId!;
    const t1 = t0 + 200 + DUNGEON.firstWaveDelayMs + TICK_MS;
    tick(t1);
    const wave1 = trialMonsters(world, sessionId);
    expect(wave1.map(m => m.name).sort()).toEqual(['守影卫士', '守影卫士', '守夜校尉', '鸣钟随从'].sort());
    expect(wave1.filter(m => m.elite)).toHaveLength(1);
    for (const m of wave1) {
      expect(m.level).toBe(18);
      expect(m.trialId).toBe(sessionId);
    }

    const { now, boss, sessionId: sid2 } = reachBoss(world, a, a, t1);
    expect(sid2).toBe(sessionId);
    expect(boss.name).toBe(DUNGEON_BOSS.name);
    expect(boss.level).toBe(DUNGEON_BOSS.level);
    expect(boss.elite).toBe(true);
    expect(boss.trialId).toBe(sessionId);
    const def = DUNGEON_DIFFICULTY_DEFS.normal;
    const hpScale = dungeonPartyHpScale(2);
    expect(boss.maxHp).toBe(Math.round(def.bossHp * hpScale));
    const baseDamage = monsterDamage(DUNGEON_BOSS.kind, DUNGEON_BOSS.level);
    expect(boss.attackDamage).toBe(Math.round(baseDamage * def.bossDamageFactor * dungeonPartyDamageScale(2)));
    const info = lastInfo(a.messages);
    expect(info?.session?.phase).toBe('boss');
    expect(info?.session?.boss).toMatchObject({
      name: DUNGEON_BOSS.name, hp: boss.hp, maxHp: boss.maxHp, phase: 1, maxPhase: 3,
      index: 3, total: 3, shielded: false, adds: 0,
    });
    // 第二波的怪物数量也按表执行。
    expect(DUNGEON_WAVES[1].monsters).toHaveLength(5);
    expect(now).toBeGreaterThan(t1);
  });

  it('单人倒地一次后自动复活，第二次倒地失败并返回', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const solo = add('孤影');
    const original = { x: solo.p.x, z: solo.p.z };
    world.dungeons.enter(solo.id, 'normal', t0 + 100);
    const enterAt = t0 + 100;
    (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(solo.p, solo.p, enterAt + 200);
    tick(enterAt + 250);
    expect(lastInfo(solo.messages)?.session?.notice).toContain('余烬');
    expect(sessionOf(solo.messages)?.phase).toBe('waves');

    tick(enterAt + 1_500);
    expect(solo.p.dead).toBe(true);
    expect(lastInfo(solo.messages)?.session?.phase).toBe('waves');

    tick(enterAt + 3_260);
    expect(solo.p.dead).toBe(false);
    expect(solo.p.hp).toBe(Math.round(solo.p.maxHp * 0.55));
    expect(Math.hypot(solo.p.x - DUNGEON_ARENA.entry.x, solo.p.z - DUNGEON_ARENA.entry.z)).toBeLessThan(2);
    expect(lastInfo(solo.messages)?.session?.phase).toBe('waves');

    // 复活后再次倒地立即失败，并保留已消耗的次数。
    (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(solo.p, solo.p, enterAt + 3_400);
    tick(enterAt + 3_450);
    expect(sessionOf(solo.messages)?.phase).toBe('failed');
    expect(sessionOf(solo.messages)?.reason).toContain('独自');
    expect(lastInfo(solo.messages)?.day.attempts).toBe(1);

    tick(enterAt + 3_450 + DUNGEON.returnDelayMs + 100);
    expect(solo.p.trialId).toBeUndefined();
    expect(solo.p.dead).toBe(false);
    expect(solo.p.x).toBeCloseTo(original.x, 3);
    expect(solo.p.z).toBeCloseTo(original.z, 3);
    expect(infos(solo.messages).length).toBeGreaterThan(0);
    expect(world.dungeons.activeCount).toBe(0);
    expect(lastInfo(solo.messages)?.session).toBeUndefined();
  });

  it('多人倒地八秒后入口复活，全员倒地才失败；断线成员退出但队友继续', () => {
    const { world, add, party, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const a = add('甲'), b = add('乙'), c = add('丙');
    party(a, b, c);
    world.dungeons.enter(a.id, 'normal', t0 + 100);
    const sessionId = a.p.trialId!;
    const start = t0 + 100;
    // 先让一名队员断线：剩下两人继续。
    world.disconnect(c.id, start + 50);
    expect(c.p.trialId).toBeUndefined();
    expect(b.p.trialId).toBe(sessionId);
    expect(sessionOf(b.messages)?.members).toHaveLength(2);
    expect(lastInfo(b.messages)?.session?.notice).toContain('丙');

    (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(b.p, a.p, start + 200);
    tick(start + 250);
    expect(b.p.dead).toBe(true);
    expect(sessionOf(a.messages)?.phase).toBe('waves');

    tick(start + 8_260);
    expect(b.p.dead).toBe(false);
    expect(b.p.hp).toBe(Math.round(b.p.maxHp * 0.5));
    expect(Math.hypot(b.p.x - DUNGEON_ARENA.entry.x, b.p.z - DUNGEON_ARENA.entry.z)).toBeLessThan(3);
    expect(sessionOf(a.messages)?.phase).toBe('waves');

    // 两人同时倒地：直接失败。
    (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(a.p, b.p, start + 8_300);
    (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(b.p, a.p, start + 8_300);
    tick(start + 8_350);
    expect(sessionOf(a.messages)?.phase).toBe('failed');
    expect(sessionOf(a.messages)?.reason).toContain('全员倒地');
  });

  it('二十五分钟超时失败并在延迟后清场返回', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const solo = add('拖延者');
    const original = { x: solo.p.x, z: solo.p.z };
    world.dungeons.enter(solo.id, 'normal', t0 + 100);
    const enterAt = t0 + 100;
    expect(DUNGEON.timeLimitMs).toBe(25 * 60_000);
    tick(enterAt + DUNGEON.timeLimitMs);
    expect(sessionOf(solo.messages)?.phase).toBe('failed');
    expect(sessionOf(solo.messages)?.reason).toContain('时间已到');
    tick(enterAt + DUNGEON.timeLimitMs + DUNGEON.returnDelayMs + 50);
    expect(solo.p.trialId).toBeUndefined();
    expect(solo.p.x).toBeCloseTo(original.x, 3);
    expect(solo.p.z).toBeCloseTo(original.z, 3);
    expect(world.dungeons.activeCount).toBe(0);
  });

  it('首领 66%/33% 护盾召唤、击破强化、通关地面掉落与奖励结算', () => {
    const { world, add, party, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const a = add('甲'), b = add('乙', DUNGEON_ARENA.entry.x + 1.2, DUNGEON_ARENA.entry.z + 1);
    const original = [{ x: a.p.x, z: a.p.z }, { x: b.p.x, z: b.p.z }];
    party(a, b);
    let { now, sessionId, boss, session } = reachBoss(world, a, a, t0 + 100);
    expect(session.phase).toBe('boss');

    // 66% 进入第一阶段壁垒。
    boss.hp = Math.floor(boss.maxHp * 0.65);
    now += TICK_MS;
    tick(now);
    expect(session.pendingSummon).toBe(2);
    expect(boss.bossCast?.skill).toBe('summon');
    expect(boss.bossCast?.radius).toBe(DUNGEON_BOSS.skills.summon.radius);
    expect(a.messages.some(m => m.t === 'bossCast' && m.cast?.skill === 'summon')).toBe(true);
    const summonResolveAt = boss.bossCast!.resolvesAt;
    now = summonResolveAt + 10;
    tick(now);
    expect(boss.trialShield).toBe(true);
    expect(session.bossStage).toBe(2);
    const adds2 = trialMonsters(world, sessionId).filter(m => m.id !== boss.id);
    expect(adds2).toHaveLength(2);
    expect(adds2.every(m => m.name === '守门护卫')).toBe(true);

    // 护盾期间对首领的伤害为 0，也不开始新的技能读条。
    const hpBefore = boss.hp;
    (world as unknown as { dealDamage: (...args: unknown[]) => unknown }).dealDamage(a.p, boss, 500, now, undefined, {}, 'melee');
    expect(boss.hp).toBe(hpBefore);
    expect(sessionOf(a.messages)?.boss).toMatchObject({ shielded: true, adds: 2, phase: 2 });

    const intervalBefore = boss.attackIntervalMs;
    const damageBefore = boss.attackDamage;
    killOne(world, a, adds2[0], now);
    expect(session.shieldAdds.size).toBe(1);
    expect(boss.trialShield).toBe(true);
    killOne(world, a, adds2[1], now);
    expect(session.shieldAdds.size).toBe(0);
    expect(boss.trialShield).toBe(false);
    expect(session.shieldBrokenStage).toBe(2);
    expect(boss.attackIntervalMs).toBe(Math.max(1_000, Math.round(intervalBefore * 0.86)));
    expect(boss.attackDamage).toBe(Math.round(damageBefore * 1.08));

    // 33% 进入最终壁垒。
    boss.hp = Math.floor(boss.maxHp * 0.32);
    now += 100;
    tick(now);
    expect(session.pendingSummon).toBe(3);
    expect(boss.bossCast?.skill).toBe('summon');
    const finalResolveAt = boss.bossCast!.resolvesAt;
    now = finalResolveAt + 10;
    tick(now);
    expect(boss.trialShield).toBe(true);
    expect(session.bossStage).toBe(3);
    const adds3 = trialMonsters(world, sessionId).filter(m => m.id !== boss.id);
    expect(adds3).toHaveLength(3);
    expect(adds3.map(m => m.name).sort()).toEqual(['未归亲卫', '鸣钟随从', '鸣钟随从'].sort());
    killAll(world, a, adds3, now);
    expect(boss.trialShield).toBe(false);

    // 击杀首领：进入 12 秒奖励阶段并掉落队伍战利品。
    const goldBefore = [a.p.bag.gold, b.p.bag.gold];
    const bonesBefore = [bagCount(a.p, 'guard_bone'), bagCount(b.p, 'guard_bone')];
    const crystalsBefore = [bagCount(a.p, 'rift_crystal'), bagCount(b.p, 'rift_crystal')];
    const killAt = now + 100;
    killOne(world, a, boss, killAt);
    expect(session.phase).toBe('cleared');
    const expected = dungeonRewardFor('normal', 0);
    expect(sessionOf(a.messages)?.reward).toEqual(expected);
    expect(sessionOf(a.messages)?.returnInMs).toBe(DUNGEON.bossVictoryDelayMs);
    expect(sessionOf(a.messages)?.phase).toBe('cleared');
    expect(boss.inWorld).toBe(false);

    const drops = trialDrops(world, sessionId);
    for (const drop of drops) {
      expect(drop.trialId).toBe(sessionId);
      expect(drop.partyEligibleIds).toEqual([a.p.characterId, b.p.characterId]);
    }
    for (const ground of DUNGEON_DIFFICULTY_DEFS.normal.groundDrops)
      expect(drops.some(d => d.item === ground.item && d.count >= ground.count)).toBe(true);

    // 12 秒后自动返回、发奖并清理掉落。
    now = killAt + DUNGEON.bossVictoryDelayMs + TICK_MS;
    tick(now);
    expect(a.p.trialId).toBeUndefined();
    expect(b.p.trialId).toBeUndefined();
    expect(a.p.x).toBeCloseTo(original[0].x, 3);
    expect(a.p.z).toBeCloseTo(original[0].z, 3);
    expect(b.p.x).toBeCloseTo(original[1].x, 3);
    expect(b.p.z).toBeCloseTo(original[1].z, 3);
    expect(a.p.bag.gold - goldBefore[0]).toBe(expected.gold);
    expect(b.p.bag.gold - goldBefore[1]).toBe(expected.gold);
    expect(bagCount(a.p, 'guard_bone') - bonesBefore[0]).toBe(expected.items.find(i => i.item === 'guard_bone')!.count);
    expect(bagCount(a.p, 'rift_crystal') - crystalsBefore[0]).toBe(expected.items.find(i => i.item === 'rift_crystal')!.count);
    expect(bagCount(b.p, 'guard_bone') - bonesBefore[1]).toBe(expected.items.find(i => i.item === 'guard_bone')!.count);
    expect(bagCount(b.p, 'rift_crystal') - crystalsBefore[1]).toBe(expected.items.find(i => i.item === 'rift_crystal')!.count);
    expect(trialDrops(world, sessionId)).toHaveLength(0);
    expect(trialMonsters(world, sessionId)).toHaveLength(0);
    expect(lastInfo(a.messages)?.day).toMatchObject({ clears: 1, attempts: 1 });
    expect(lastInfo(a.messages)?.records[0]).toMatchObject({ difficulty: 'normal', names: '甲、乙' });
    expect(world.dungeons.activeCount).toBe(0);
  });

  it('裂地重斩与灰潮冲击按范围与朝向结算，走位可躲开', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const solo = add('闪避者');
    const { now: spawnAt, sessionId, boss, session } = reachBoss(world, solo, solo, t0 + 100);
    boss.hp = boss.maxHp; // 避免读条过程中触发护盾阶段
    const center = DUNGEON_ARENA.center;
    boss.x = center.x; boss.z = center.z;
    solo.p.x = center.x + 3; solo.p.z = center.z;

    // 裂地重斩：读条结束后离开红圈就不受伤。
    let resolveAt = prepareCast(world, solo, boss, session, 0, spawnAt + TICK_MS);
    expect(boss.bossCast).toMatchObject({ skill: 'slam', radius: DUNGEON_BOSS.skills.slam.radius });
    solo.p.x = center.x + 8;
    let hpBefore = solo.p.hp;
    tick(resolveAt + 10);
    expect(solo.p.hp).toBe(hpBefore);

    // 站在红圈内则受到重斩伤害。
    solo.p.x = center.x + 3;
    resolveAt = prepareCast(world, solo, boss, session, 0, resolveAt + 50);
    hpBefore = solo.p.hp;
    tick(resolveAt + 10);
    expect(hpBefore - solo.p.hp).toBeGreaterThan(0);

    // 灰潮冲击：读条时面向目标（北侧），读条后绕到背后可躲开。
    boss.x = center.x; boss.z = center.z;
    solo.p.x = center.x; solo.p.z = center.z + 4;
    resolveAt = prepareCast(world, solo, boss, session, 1, resolveAt + 50);
    expect(boss.bossCast?.skill).toBe('breath');
    expect(boss.bossCast?.range).toBe(DUNGEON_BOSS.skills.breath.range);
    solo.p.x = center.x; solo.p.z = center.z - 4;
    hpBefore = solo.p.hp;
    tick(resolveAt + 10);
    expect(solo.p.hp).toBe(hpBefore);

    // 留在正前方扇形内会承受吐息伤害。
    solo.p.x = center.x; solo.p.z = center.z + 4;
    resolveAt = prepareCast(world, solo, boss, session, 1, resolveAt + 50);
    hpBefore = solo.p.hp;
    tick(resolveAt + 10);
    expect(hpBefore - solo.p.hp).toBeGreaterThan(0);
    expect(sessionId).toBe(session.id);
  });

  it('锁魂链单人重伤眩晕，两人分摊更轻，圈内只有一人时仍算单吃', () => {
    // 单人承受。
    const soloSetup = setup();
    const t0 = 10_000;
    soloSetup.tick(t0);
    const solo = soloSetup.add('独狼');
    const soloBoss = reachBoss(soloSetup.world, solo, solo, t0 + 100);
    const center = DUNGEON_ARENA.center;
    soloBoss.boss.x = center.x; soloBoss.boss.z = center.z;
    soloBoss.boss.hp = soloBoss.boss.maxHp;
    solo.p.x = center.x + 1; solo.p.z = center.z;
    let resolveAt = prepareCast(soloSetup.world, solo, soloBoss.boss, soloBoss.session, 2, soloBoss.now + TICK_MS);
    expect(soloBoss.boss.bossCast).toMatchObject({ skill: 'chains', targetId: solo.p.id });
    solo.p.x = soloBoss.boss.bossCast!.x; solo.p.z = soloBoss.boss.bossCast!.z;
    let soloHp = solo.p.hp;
    soloSetup.tick(resolveAt + 10);
    const soloLoss = soloHp - solo.p.hp;
    expect(soloLoss).toBeGreaterThan(0);
    expect(solo.p.stunnedUntil ?? 0).toBeGreaterThan(resolveAt);
    expect(sessionOf(solo.messages)?.notice).toContain('只锁住');

    // 两人同名点位分摊：无人眩晕。
    const duoSetup = setup();
    duoSetup.tick(t0);
    const a = duoSetup.add('甲'), b = duoSetup.add('乙');
    duoSetup.party(a, b);
    const duoBoss = reachBoss(duoSetup.world, a, a, t0 + 100);
    duoBoss.boss.x = center.x; duoBoss.boss.z = center.z;
    duoBoss.boss.hp = duoBoss.boss.maxHp;
    a.p.x = center.x + 1; a.p.z = center.z;
    b.p.x = center.x + 1; b.p.z = center.z;
    resolveAt = prepareCast(duoSetup.world, a, duoBoss.boss, duoBoss.session, 2, duoBoss.now + TICK_MS);
    const cast = duoBoss.boss.bossCast!;
    expect(cast.skill).toBe('chains');
    expect(cast.targetId).toBe(b.p.id);
    a.p.x = cast.x; a.p.z = cast.z;
    b.p.x = cast.x; b.p.z = cast.z;
    const before = [a.p.hp, b.p.hp];
    duoSetup.tick(resolveAt + 10);
    const lossA = before[0] - a.p.hp, lossB = before[1] - b.p.hp;
    expect(lossA).toBeGreaterThan(0);
    expect(lossB).toBeGreaterThan(0);
    expect(Math.abs(lossA - lossB)).toBeLessThanOrEqual(1);
    expect(lossA).toBeLessThan(soloLoss);
    expect(a.p.stunnedUntil ?? 0).toBeLessThanOrEqual(resolveAt);
    expect(b.p.stunnedUntil ?? 0).toBeLessThanOrEqual(resolveAt);
    expect(lastInfo(a.messages)?.session?.notice ?? '').toContain('分摊');

    // 两人队伍但圈内只有一人：按单人重击处理并眩晕。
    const loneSetup = setup();
    loneSetup.tick(t0);
    const x = loneSetup.add('甲'), y = loneSetup.add('乙');
    loneSetup.party(x, y);
    const loneBoss = reachBoss(loneSetup.world, x, x, t0 + 100);
    loneBoss.boss.x = center.x; loneBoss.boss.z = center.z;
    loneBoss.boss.hp = loneBoss.boss.maxHp;
    x.p.x = center.x + 1; x.p.z = center.z;
    y.p.x = center.x + 1; y.p.z = center.z;
    resolveAt = prepareCast(loneSetup.world, x, loneBoss.boss, loneBoss.session, 2, loneBoss.now + TICK_MS);
    const loneCast = loneBoss.boss.bossCast!;
    expect(loneCast.skill).toBe('chains');
    y.p.x = center.x + 12; y.p.z = center.z;
    x.p.x = loneCast.x; x.p.z = loneCast.z;
    const beforeX = x.p.hp, beforeY = y.p.hp;
    loneSetup.tick(resolveAt + 10);
    expect(beforeX - x.p.hp).toBeGreaterThan(0);
    expect(y.p.hp).toBe(beforeY);
    expect(x.p.stunnedUntil ?? 0).toBeGreaterThan(resolveAt);
  });

  it('六波后依次连战三位首领，封门石将只有一次壁垒且前一位倒下不清关', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const solo = add('先行者');
    let { now, sessionId, boss, session } = reachBoss(world, solo, solo, t0 + 100, 'normal', 0);
    const def = DUNGEON_DIFFICULTY_DEFS.normal;
    const first = DUNGEON_BOSSES[0];
    const hpScale = dungeonPartyHpScale(1);
    const dmgScale = dungeonPartyDamageScale(1);
    expect(boss.name).toBe(first.name);
    expect(boss.level).toBe(first.level);
    expect(boss.maxHp).toBe(Math.max(1, Math.round(def.bossHp * first.hpFactor * hpScale)));
    const baseDamage = monsterDamage(first.kind, first.level);
    expect(Math.abs(boss.attackDamage - Math.round(baseDamage * def.bossDamageFactor * first.damageFactor * dmgScale))).toBeLessThanOrEqual(1);
    expect(sessionOf(solo.messages)?.boss).toMatchObject({ index: 1, total: 3, maxPhase: 2, phase: 1, shielded: false });

    // 唯一一次 50% 壁垒。
    boss.hp = Math.floor(boss.maxHp * 0.49);
    now += TICK_MS;
    tick(now);
    expect(session.pendingSummon).toBe(2);
    expect(boss.bossCast?.skill).toBe('summon');
    now = boss.bossCast!.resolvesAt + 10;
    tick(now);
    expect(boss.trialShield).toBe(true);
    expect(session.bossStage).toBe(2);
    const adds = trialMonsters(world, sessionId).filter(m => m.id !== boss.id);
    expect(adds.map(m => m.name)).toEqual(['封门石卫', '封门石卫']);
    expect(sessionOf(solo.messages)?.boss).toMatchObject({ index: 1, total: 3, maxPhase: 2, phase: 2, shielded: true, adds: 2 });
    killAll(world, solo, adds, now);
    expect(boss.trialShield).toBe(false);
    expect(session.bossStage).toBe(2);

    // 封门石将没有第二道壁垒。
    boss.hp = Math.floor(boss.maxHp * 0.15);
    now += 100;
    tick(now);
    expect(session.pendingSummon).toBeNull();
    expect(session.bossStage).toBe(2);

    killOne(world, solo, boss, now + 50);
    now += TICK_MS;
    tick(now);
    expect(session.phase).toBe('boss');
    expect(session.bossId).toBeUndefined();
    expect(session.bossIndex).toBe(1);
    expect(trialMonsters(world, sessionId)).toHaveLength(0);
    expect(sessionOf(solo.messages)?.waveName).toContain(DUNGEON_BOSSES[1].name);
    expect(sessionOf(solo.messages)?.boss).toBeUndefined();
  });

  it('钟台旧将两次壁垒后轮到最终首领，只有最终首领倒下才通关', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const solo = add('攻坚者');
    let { now, sessionId, boss, session } = reachBoss(world, solo, solo, t0 + 100, 'normal', 1);
    const def = DUNGEON_DIFFICULTY_DEFS.normal;
    const second = DUNGEON_BOSSES[1];
    const hpScale = dungeonPartyHpScale(1);
    const dmgScale = dungeonPartyDamageScale(1);
    expect(boss.name).toBe(second.name);
    expect(boss.maxHp).toBe(Math.max(1, Math.round(def.bossHp * second.hpFactor * hpScale)));
    const baseDamage = monsterDamage(second.kind, second.level);
    expect(Math.abs(boss.attackDamage - Math.round(baseDamage * def.bossDamageFactor * second.damageFactor * dmgScale))).toBeLessThanOrEqual(1);
    expect(sessionOf(solo.messages)?.boss).toMatchObject({ index: 2, total: 3, maxPhase: 3, phase: 1 });

    // 62% 第一道壁垒。
    boss.hp = Math.floor(boss.maxHp * 0.6);
    now += TICK_MS;
    tick(now);
    expect(session.pendingSummon).toBe(2);
    now = boss.bossCast!.resolvesAt + 10;
    tick(now);
    let adds = trialMonsters(world, sessionId).filter(m => m.id !== boss.id);
    expect(adds.map(m => m.name)).toEqual(['钟台守卫', '钟台守卫']);
    expect(boss.trialShield).toBe(true);
    killAll(world, solo, adds, now);
    expect(boss.trialShield).toBe(false);

    // 28% 第二道壁垒。
    boss.hp = Math.floor(boss.maxHp * 0.2);
    now += 100;
    tick(now);
    expect(session.pendingSummon).toBe(3);
    expect(boss.bossCast?.skill).toBe('summon');
    now = boss.bossCast!.resolvesAt + 10;
    tick(now);
    adds = trialMonsters(world, sessionId).filter(m => m.id !== boss.id);
    expect(adds.map(m => m.name).sort()).toEqual(['未归亲卫', '鸣钟随从', '鸣钟随从'].sort());
    expect(sessionOf(solo.messages)?.boss).toMatchObject({ index: 2, total: 3, maxPhase: 3, phase: 3, shielded: true, adds: 3 });
    killAll(world, solo, adds, now);
    expect(boss.trialShield).toBe(false);

    // 击倒钟台旧将后进入最终首领，而不是直接结算。
    killOne(world, solo, boss, now + 50);
    now += TICK_MS;
    tick(now);
    expect(session.phase).toBe('boss');
    expect(session.bossIndex).toBe(2);
    expect(session.bossId).toBeUndefined();
    expect(sessionOf(solo.messages)?.reward).toBeUndefined();
    expect(sessionOf(solo.messages)?.waveName).toContain(DUNGEON_BOSS.name);

    now = Math.max(now, session.nextSpawnAt) + TICK_MS;
    tick(now);
    const finalBossId = session.bossId!;
    const finalBoss = (world as unknown as { monstersById: Map<number, Monster> }).monstersById.get(finalBossId)!;
    expect(finalBoss.name).toBe(DUNGEON_BOSS.name);
    expect(finalBoss.maxHp).toBe(Math.max(1, Math.round(def.bossHp * DUNGEON_BOSS.hpFactor * hpScale)));
    expect(sessionOf(solo.messages)?.boss).toMatchObject({ index: 3, total: 3, maxPhase: 3, phase: 1 });
    finalBoss.hp = finalBoss.maxHp;
    killOne(world, solo, finalBoss, now + 50);
    expect(session.phase).toBe('cleared');
    expect(sessionOf(solo.messages)?.reward).toEqual(dungeonRewardFor('normal', 0));
    const drops = trialDrops(world, sessionId);
    const finalPoint = DUNGEON_BOSSES[2].point;
    expect(drops.length).toBeGreaterThan(0);
    expect(Math.min(...drops.map(d => Math.hypot(d.x - finalPoint.x, d.z - finalPoint.z)))).toBeLessThan(10);
  });

  it('副本与主世界、不同副本会话的视野互相隔离', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const observer = add('路人', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 2);
    const a = add('一号', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 1);
    const b = add('二号', DUNGEON_ARENA.entry.x + 1, DUNGEON_ARENA.entry.z + 1);
    world.dungeons.enter(a.id, 'normal', t0 + 100);
    world.dungeons.enter(b.id, 'normal', t0 + 200);
    expect(a.p.trialId).toBe(1);
    expect(b.p.trialId).toBe(2);
    const view = (world as unknown as { view: { canSee: (p: Player, e: unknown) => boolean } }).view;
    expect(view.canSee(a.p, b.p)).toBe(false);
    expect(a.p.visiblePlayers.has(b.p.id)).toBe(false);
    expect(observer.p.visiblePlayers.has(a.p.id)).toBe(false);
    expect(observer.messages.some(m => m.t === 'leave' && m.ids.includes(a.p.id))).toBe(true);

    const t1 = t0 + 200 + DUNGEON.firstWaveDelayMs + TICK_MS;
    world.tick(t1);
    const monstersA = trialMonsters(world, 1), monstersB = trialMonsters(world, 2);
    expect(monstersA.length).toBeGreaterThan(0);
    expect(monstersB.length).toBeGreaterThan(0);
    for (const m of monstersA) expect(view.canSee(a.p, m)).toBe(true);
    for (const m of monstersB) {
      expect(view.canSee(a.p, m)).toBe(false);
      expect(view.canSee(b.p, m)).toBe(true);
    }
    // 主世界观察者的视野里不会出现副本里的任何实体。
    for (const m of [...monstersA, ...monstersB]) expect(view.canSee(observer.p, m)).toBe(false);

    // 离开后回到主世界，重新能被主世界看到。
    world.dungeons.leave(a.id, t1 + 50);
    expect(view.canSee(a.p, observer.p)).toBe(true);
    expect(observer.p.visiblePlayers.has(a.p.id)).toBe(true);
    expect(a.p.visiblePlayers.has(b.p.id)).toBe(false);
  });

  it('挑战难度按定义提升波次与首领的生命和伤害', () => {
    const t0 = 10_000;
    const run = (difficulty: 'normal' | 'hard') => {
      const env = setup();
      env.tick(t0);
      const solo = env.add('测试者');
      env.world.dungeons.enter(solo.id, difficulty, t0 + 100);
      const sessionId = solo.p.trialId!;
      const session = getSession(env.world, sessionId);
      env.tick(session.nextSpawnAt + TICK_MS);
      const firstWave = trialMonsters(env.world, sessionId).sort((x, y) => x.id - y.id);
      const boss = reachBoss(env.world, solo, solo, session.nextSpawnAt + TICK_MS);
      return { world: env.world, solo, firstWave, boss: boss.boss };
    };
    const normal = run('normal');
    const hard = run('hard');
    expect(normal.firstWave).toHaveLength(DUNGEON_WAVES[0].monsters.length);
    expect(hard.firstWave).toHaveLength(DUNGEON_WAVES[0].monsters.length);
    for (let i = 0; i < normal.firstWave.length; i++) {
      expect(Math.abs(hard.firstWave[i].maxHp / normal.firstWave[i].maxHp - DUNGEON_DIFFICULTY_DEFS.hard.hpMultiplier)).toBeLessThan(0.03);
      const damageRatio = hard.firstWave[i].attackDamage / normal.firstWave[i].attackDamage;
      expect(Math.abs(damageRatio - DUNGEON_DIFFICULTY_DEFS.hard.damageMultiplier / DUNGEON_DIFFICULTY_DEFS.normal.damageMultiplier)).toBeLessThan(0.1);
    }
    expect(normal.boss.maxHp).toBe(Math.round(DUNGEON_DIFFICULTY_DEFS.normal.bossHp * DUNGEON.partyHpScale[0]));
    expect(hard.boss.maxHp).toBe(Math.round(DUNGEON_DIFFICULTY_DEFS.hard.bossHp * DUNGEON.partyHpScale[0]));
    const base = monsterDamage(DUNGEON_BOSS.kind, DUNGEON_BOSS.level);
    expect(hard.boss.attackDamage - Math.round(base * DUNGEON_DIFFICULTY_DEFS.hard.bossDamageFactor * DUNGEON.partyDamageScale[0])).toBeLessThanOrEqual(1);
    expect(hard.boss.attackDamage).toBeGreaterThan(normal.boss.attackDamage);
  });

  it('通关奖励阶段主动离开会立刻结算奖励并返回', () => {
    const { world, add, tick } = setup();
    const t0 = 10_000;
    tick(t0);
    const solo = add('提前离场');
    const original = { x: solo.p.x, z: solo.p.z };
    const { now, sessionId, boss } = reachBoss(world, solo, solo, t0 + 100);
    boss.hp = boss.maxHp;
    const goldBefore = solo.p.bag.gold;
    const bonesBefore = bagCount(solo.p, 'guard_bone');
    killOne(world, solo, boss, now + 50);
    expect(sessionOf(solo.messages)?.phase).toBe('cleared');
    expect(trialDrops(world, sessionId).length).toBeGreaterThan(0);
    world.dungeons.leave(solo.id, now + 100);
    const expected = dungeonRewardFor('normal', 0);
    expect(solo.p.trialId).toBeUndefined();
    expect(solo.p.x).toBeCloseTo(original.x, 3);
    expect(solo.p.z).toBeCloseTo(original.z, 3);
    expect(solo.p.bag.gold - goldBefore).toBe(expected.gold);
    expect(bagCount(solo.p, 'guard_bone') - bonesBefore).toBe(expected.items.find(i => i.item === 'guard_bone')!.count);
    expect(sessionOf(solo.messages)).toBeUndefined();
    expect(lastInfo(solo.messages)?.teleport).toEqual({ x: original.x, z: original.z });
    expect(trialDrops(world, sessionId)).toHaveLength(0);
    expect(world.dungeons.activeCount).toBe(0);
  });
});









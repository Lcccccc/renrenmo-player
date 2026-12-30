import { describe, expect, it } from 'vitest';
import {
  DUNGEON_ARENA, MAX_TOTAL_XP, ROGUE, defaultAppearance, emptyMap, rogueBossDef, TICK_MS,
} from '@mmo/shared';
import type { RogueBoonId, RogueInfo, ServerMsg } from '@mmo/shared';
import type { Drop, Monster, Player } from '../src/entity';
import { World } from '../src/world';

interface Who { id: number; p: Player; messages: ServerMsg[] }

function setup() {
  const world = new World(emptyMap(512), () => 0.5);
  const players = (world as unknown as { players: Map<number, Player> }).players;
  const add = (name: string, x: number = DUNGEON_ARENA.entry.x, z: number = DUNGEON_ARENA.entry.z + 1, level = 1): Who => {
    const messages: ServerMsg[] = [];
    const xp = level >= 30 ? MAX_TOTAL_XP : 0;
    const id = world.join(name, { send: m => messages.push(m) }, 0, { x, z }, 100, {}, null,
      { characterId: players.size + 1, faction: 'stonewatch', appearance: defaultAppearance('male'), xp });
    const p = players.get(id)!;
    if (level < 30) p.level = level;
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
  return { world, add, party };
}

const rogueInfos = (messages: ServerMsg[]): RogueInfo[] => messages.flatMap(m => m.t === 'rogueState' ? [m.info] : []);
const lastRogue = (messages: ServerMsg[]): RogueInfo | undefined => rogueInfos(messages).at(-1);
const rogueErrors = (messages: ServerMsg[]) => messages.flatMap(m => m.t === 'rogueError' ? [m.reason] : []);

function rogueMonsters(world: World, trialId: number): Monster[] {
  return [...(world as unknown as { monstersById: Map<number, Monster> }).monstersById.values()]
    .filter(m => m.trialId === trialId && m.inWorld && !m.dead);
}

function rogueDrops(world: World, trialId: number): Drop[] {
  return [...(world as unknown as { drops: Map<number, Drop> }).drops.values()]
    .filter(d => d.trialId === trialId);
}

function kill(world: World, victim: unknown, killer: unknown, now: number) {
  (world as unknown as { kill: (e: unknown, a: unknown, t: number) => void }).kill(victim, killer, now);
}

function killAll(world: World, who: Who, sessionId: number, now: number): void {
  for (const m of rogueMonsters(world, sessionId)) kill(world, m, who.p, now);
}

function enterRogue(world: World, who: Who, now: number): number {
  world.dungeons.enterRogue(who.id, now);
  expect(who.p.trialId).toBeGreaterThan(0);
  return who.p.trialId!;
}

function snapshot(world: World, trialId: number) {
  return world.dungeons.rogueSnapshot(trialId)!;
}

/** 清掉当前幕小怪并选一枚戏签，进入下一幕。返回下一幕小怪的刷新时间。 */
function clearStageAndPick(world: World, who: Who, sessionId: number, now: number, preferred?: RogueBoonId): number {
  let t = now + TICK_MS;
  world.tick(t);
  killAll(world, who, sessionId, t);
  t += TICK_MS;
  world.tick(t);
  const view = lastRogue(who.messages)?.session;
  expect(view?.phase).toBe('draft');
  const choice = preferred && view!.choices.some(c => c.id === preferred) ? preferred : view!.choices[0].id;
  world.dungeons.chooseRogue(who.id, choice, t);
  t += TICK_MS;
  world.tick(t);
  return t;
}

describe('石溪遗境·百相戏台 服务端', () => {
  it('入口等级、位置校验与单人进入', () => {
    const { world, add } = setup();
    const t0 = 10_000;
    world.tick(t0);
    const low = add('新芽', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 1, 5);
    world.dungeons.enterRogue(low.id, t0 + 10);
    expect(rogueErrors(low.messages)).toContain('levelTooLow');
    expect(low.p.trialId).toBeUndefined();

    const far = add('远方旅人', DUNGEON_ARENA.entry.x + 60, DUNGEON_ARENA.entry.z, 20);
    world.dungeons.enterRogue(far.id, t0 + 20);
    expect(far.p.trialId).toBeUndefined();

    const solo = add('独演者', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 1, 18);
    const original = { x: solo.p.x, z: solo.p.z };
    const sessionId = enterRogue(world, solo, t0 + 100);
    expect(solo.p.trialId).toBe(sessionId);
    expect(solo.p.rogueBoon).toEqual({ damage: 1, taken: 1 });
    expect(lastRogue(solo.messages)?.session?.phase).toBe('battle');
    expect(lastRogue(solo.messages)?.teleport).toBeDefined();
    expect(solo.p.x).not.toBeCloseTo(original.x, 1);
    expect(world.dungeons.activeCount).toBe(1);

    // 进入时没有次数、金币或物品奖励，不开每日次数。
    expect(solo.p.bag.gold).toBe(0);
    world.dungeons.leaveRogue(solo.id, t0 + 200);
    expect(solo.p.trialId).toBeUndefined();
    expect(solo.p.rogueBoon).toBeUndefined();
    expect(solo.p.x).toBeCloseTo(original.x, 3);
    expect(solo.p.z).toBeCloseTo(original.z, 3);
    expect(world.dungeons.activeCount).toBe(0);
  });

  it('六幕流程：五幕随机小怪与戏签、壁垒召唤、通关幻化解锁与零掉落', () => {
    const { world, add } = setup();
    const t0 = 10_000;
    world.tick(t0);
    const solo = add('戏台旅人', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 1, 20);
    const original = { x: solo.p.x, z: solo.p.z };
    const sessionId = enterRogue(world, solo, t0 + 100);
    let now = t0 + 100;

    // 首幕延迟刷新随机小怪群。
    now += ROGUE.firstStageDelayMs + TICK_MS;
    world.tick(now);
    expect(rogueMonsters(world, sessionId).length).toBeGreaterThanOrEqual(4);
    expect(lastRogue(solo.messages)?.session?.stageTitle).toContain('第 1 幕');

    const picks: RogueBoonId[] = ['flame', 'guard', 'ember', 'spring', 'frenzy'];
    for (let stage = 0; stage < ROGUE.battleStages; stage++) {
      now = clearStageAndPick(world, solo, sessionId, now, picks[stage]);
      const snap = snapshot(world, sessionId);
      expect(snap.stageIndex).toBe(stage + 1);
      expect(lastRogue(solo.messages)?.session?.boons.length).toBeGreaterThanOrEqual(1);
      if (stage < ROGUE.battleStages - 1) {
        expect(snap.phase).toBe('battle');
        const next = lastRogue(solo.messages)!.session!;
        now = Math.max(now, now + ROGUE.nextStageDelayMs) + TICK_MS;
        world.tick(now);
        expect(rogueMonsters(world, sessionId).length).toBeGreaterThanOrEqual(4);
        expect(next.stage).toBe(stage + 2);
        // 换幕传送到新戏台。
        expect(rogueInfos(solo.messages).some(info => !!info.teleport && info.session?.stage === stage + 2)).toBe(true);
      }
    }
    const snap = snapshot(world, sessionId);
    expect(snap.phase).toBe('boss');
    const boonCounts = Object.values(snap.boons).reduce((a, b) => a + b, 0);
    expect(boonCounts).toBe(ROGUE.battleStages);
    expect(snap.lives).toBe(1 + snap.boons.ember);
    expect(solo.p.rogueBoon?.damage).toBeCloseTo(1 + 0.18 * snap.boons.flame + 0.30 * snap.boons.frenzy, 5);
    expect(solo.p.rogueBoon?.taken).toBeCloseTo(
      Math.max(0.4, 1 - 0.12 * Math.min(4, snap.boons.guard) + 0.15 * snap.boons.frenzy), 5);

    // 终幕首领刷新。
    now += ROGUE.nextStageDelayMs + TICK_MS;
    world.tick(now);
    const boss = rogueMonsters(world, sessionId).find(m => m.id === (world.dungeons as unknown as { rogueSessions: Map<number, { bossId?: number }> }).rogueSessions.get(sessionId)!.bossId);
    expect(boss).toBeDefined();
    expect(boss!.trialShield).toBe(false);
    expect(boss!.bossCast).toBeNull();
    const bossDef = rogueBossDef(snap.bossIndex);
    expect(boss!.name).toBe(bossDef.name);

    // 血量降到 55% 以下触发唯一壁垒召唤。
    boss!.hp = Math.floor(boss!.maxHp * ROGUE.bossShieldThreshold);
    boss!.ai = 'chase';
    boss!.targetId = solo.p.id;
    now += TICK_MS;
    world.tick(now);
    expect(boss!.bossCast?.skill).toBe('summon');
    const resolveAt = boss!.bossCast!.resolvesAt;
    now = resolveAt + TICK_MS;
    world.tick(now);
    expect(boss!.trialShield).toBe(true);
    const adds = rogueMonsters(world, sessionId).filter(m => m.id !== boss!.id);
    expect(adds.length).toBe(bossDef.phase2Adds.length);
    expect(lastRogue(solo.messages)?.session?.boss?.shielded).toBe(true);
    expect(lastRogue(solo.messages)?.session?.boss?.adds).toBe(adds.length);

    // 清掉全部护卫后壁垒破碎。
    for (const add of adds) kill(world, add, solo.p, now);
    now += TICK_MS;
    world.tick(now);
    expect(boss!.trialShield).toBe(false);
    expect(lastRogue(solo.messages)?.session?.boss?.shielded).toBe(false);

    // 击倒首领：解锁一件无属性幻化，不产生任何掉落。
    kill(world, boss!, solo.p, now + TICK_MS);
    now += TICK_MS;
    world.tick(now);
    const cleared = lastRogue(solo.messages);
    expect(cleared?.session?.phase).toBe('cleared');
    expect(cleared?.session?.reward?.cosmeticId).toBeDefined();
    expect(solo.p.appearance?.cosmeticUnlocks).toEqual([cleared!.session!.reward!.cosmeticId]);
    expect(rogueDrops(world, sessionId)).toHaveLength(0);
    expect(solo.p.bag.gold).toBe(0);
    expect([...solo.p.bag.slots].every(slot => slot === null)).toBe(true);

    // 通关展示后返回入口原位并清理会话。
    now += ROGUE.victoryDelayMs + TICK_MS;
    world.tick(now);
    expect(solo.p.trialId).toBeUndefined();
    expect(solo.p.rogueBoon).toBeUndefined();
    expect(solo.p.x).toBeCloseTo(original.x, 3);
    expect(solo.p.z).toBeCloseTo(original.z, 3);
    expect(world.dungeons.activeCount).toBe(0);
    expect(lastRogue(solo.messages)?.session).toBeUndefined();
    expect(lastRogue(solo.messages)?.records[0]?.elapsedMs).toBeGreaterThan(0);
  });

  it('单人倒地消耗余烬重燃，第二次全员倒地失败并返回', () => {
    const { world, add } = setup();
    const t0 = 10_000;
    world.tick(t0);
    const solo = add('余烬客', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 1, 18);
    const original = { x: solo.p.x, z: solo.p.z };
    const sessionId = enterRogue(world, solo, t0 + 100);
    let now = t0 + 100;

    kill(world, solo.p, solo.p, now + 200);
    now += 250;
    world.tick(now);
    expect(snapshot(world, sessionId).lives).toBe(0);
    expect(lastRogue(solo.messages)?.session?.phase).toBe('battle');
    expect(lastRogue(solo.messages)?.session?.notice).toContain('余烬');

    // 八秒后在当前戏台复活。
    now += ROGUE.reviveDelayMs + 200;
    world.tick(now);
    expect(solo.p.dead).toBe(false);
    expect(solo.p.hp).toBe(Math.round(solo.p.maxHp * 0.55));
    expect(lastRogue(solo.messages)?.session?.phase).toBe('battle');

    kill(world, solo.p, solo.p, now + 200);
    now += 250;
    world.tick(now);
    expect(lastRogue(solo.messages)?.session?.phase).toBe('failed');
    expect(lastRogue(solo.messages)?.session?.reason).toContain('全员倒地');
    expect(rogueDrops(world, sessionId)).toHaveLength(0);

    now += ROGUE.returnDelayMs + 100;
    world.tick(now);
    expect(solo.p.trialId).toBeUndefined();
    expect(solo.p.x).toBeCloseTo(original.x, 3);
    expect(solo.p.z).toBeCloseTo(original.z, 3);
    expect(world.dungeons.activeCount).toBe(0);
  });

  it('多人共享戏签：每位成员可点选，断线成员退出但队友继续', () => {
    const { world, add, party } = setup();
    const t0 = 10_000;
    world.tick(t0);
    const a = add('甲', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 1, 20);
    const b = add('乙', DUNGEON_ARENA.entry.x + 1, DUNGEON_ARENA.entry.z + 1, 20);
    party(a, b);
    const sessionId = enterRogue(world, a, t0 + 100);
    expect(b.p.trialId).toBe(sessionId);
    expect(snapshot(world, sessionId)).toBeDefined();

    let now = t0 + 100 + ROGUE.firstStageDelayMs + TICK_MS;
    world.tick(now);
    now = clearStageAndPick(world, b, sessionId, now, 'flame');
    const shared = snapshot(world, sessionId).boons;
    expect(Object.values(shared).reduce((x, y) => x + y, 0)).toBe(1);
    const expectedDamage = 1 + 0.18 * shared.flame + 0.30 * shared.frenzy;
    expect(a.p.rogueBoon?.damage).toBeCloseTo(expectedDamage, 5);
    expect(b.p.rogueBoon?.damage).toBeCloseTo(expectedDamage, 5);

    // 队长断线退出，乙仍在戏台中继续下一幕。
    world.disconnect(a.id, now + 10);
    expect(a.p.trialId).toBeUndefined();
    expect(b.p.trialId).toBe(sessionId);
    expect(world.dungeons.activeCount).toBe(1);
    expect(lastRogue(b.messages)?.session?.members.some(m => m.name === '甲')).toBe(false);
  });

  it('幻化装备只允许已解锁编号，外观修改不会抹掉解锁记录', () => {
    const { world, add } = setup();
    const t0 = 10_000;
    world.tick(t0);
    const who = add('收藏家', DUNGEON_ARENA.entry.x, DUNGEON_ARENA.entry.z + 1, 20);
    world.dungeons.syncRogue(who.id, t0 + 10);
    expect(lastRogue(who.messages)?.cosmetics.unlocked).toEqual([]);

    // 未解锁时拒绝并返回 cosmeticLocked。
    world.dungeons.setRogueCosmetic(who.id, 'weapon', 'ember_flow');
    expect(rogueErrors(who.messages)).toContain('cosmeticLocked');
    expect(who.p.appearance?.cosmeticWeapon).toBeUndefined();

    expect(world.unlockCosmetic(who.p, 'ember_flow')).toBe(true);
    expect(world.unlockCosmetic(who.p, 'ember_flow')).toBe(false);
    world.dungeons.setRogueCosmetic(who.id, 'weapon', 'ember_flow');
    expect(who.p.appearance?.cosmeticWeapon).toBe('ember_flow');
    expect(who.messages.some(m => m.t === 'appearance' && m.appearance.cosmeticWeapon === 'ember_flow')).toBe(true);
    expect(lastRogue(who.messages)?.cosmetics.weapon).toBe('ember_flow');

    world.unlockCosmetic(who.p, 'aurora_ribbon');
    world.dungeons.setRogueCosmetic(who.id, 'body', 'aurora_ribbon');
    expect(who.p.appearance?.cosmeticBody).toBe('aurora_ribbon');

    // 普通外观修改保留幻化解锁与当前穿戴。
    world.changeAppearance(who.id, defaultAppearance('female', 'regular'), t0 + 100);
    expect(who.p.appearance?.cosmeticWeapon).toBe('ember_flow');
    expect(who.p.appearance?.cosmeticBody).toBe('aurora_ribbon');
    expect(who.p.appearance?.cosmeticUnlocks).toEqual(['ember_flow', 'aurora_ribbon']);

    // 卸下后字段删除。
    world.dungeons.setRogueCosmetic(who.id, 'weapon', null);
    expect(who.p.appearance?.cosmeticWeapon).toBeUndefined();
  });
});
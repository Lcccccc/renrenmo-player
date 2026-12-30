import { describe, expect, it } from 'vitest';
import {
  DUNGEON, DUNGEON_ARENA, DUNGEON_BOSS, DUNGEON_BOSSES, DUNGEON_DIFFICULTIES, DUNGEON_DIFFICULTY_DEFS,
  DUNGEON_ROOMS, DUNGEON_WAVES, decodeClientMsg, dungeonBossSkillText, dungeonClearScale, dungeonPartyCount,
  dungeonAllowsPoint, dungeonPartyDamageScale, dungeonPartyHpScale, dungeonRewardFor, isDungeonDifficulty,
} from '../src/index';

const decode = (msg: object) => decodeClientMsg(JSON.stringify(msg));

describe('石溪遗境·未归之门副本规则', () => {
  it('副本协议只接受明确字段和难度枚举', () => {
    expect(decode({ t: 'dungeonSync' })).toEqual({ t: 'dungeonSync' });
    expect(decode({ t: 'dungeonLeave' })).toEqual({ t: 'dungeonLeave' });
    for (const difficulty of DUNGEON_DIFFICULTIES)
      expect(decode({ t: 'dungeonEnter', difficulty })).toEqual({ t: 'dungeonEnter', difficulty });
    for (const msg of [
      { t: 'dungeonSync', difficulty: 'normal' }, { t: 'dungeonLeave', x: 1 },
      { t: 'dungeonEnter' }, { t: 'dungeonEnter', difficulty: 'heroic' },
      { t: 'dungeonEnter', difficulty: 'normal', extra: true },
      { t: 'dungeonEnter', difficulty: null },
    ]) expect(decode(msg)).toBeNull();
    expect(isDungeonDifficulty('normal')).toBe(true);
    expect(isDungeonDifficulty('hard')).toBe(true);
    expect(isDungeonDifficulty('HARD')).toBe(false);
  });

  it('人数缩放和当日通关奖励系数逐档递减', () => {
    expect([1, 2, 3, 4, 5, 9].map(dungeonPartyCount)).toEqual([1, 2, 3, 4, 4, 4]);
    const hp = [1, 2, 3, 4].map(dungeonPartyHpScale);
    const dmg = [1, 2, 3, 4].map(dungeonPartyDamageScale);
    expect(hp).toEqual([0.5, 3.2, 5.6, 9.2]);
    expect(dmg).toEqual([0.55, 0.82, 0.94, 1.05]);
    for (let i = 1; i < hp.length; i++) expect(hp[i]).toBeGreaterThan(hp[i - 1]);
    for (let i = 1; i < dmg.length; i++) expect(dmg[i]).toBeGreaterThan(dmg[i - 1]);
    expect([0, 1, 2, 3, 4, 5, 8].map(dungeonClearScale)).toEqual([1, 0.85, 0.7, 0.6, 0.5, 0.5, 0.5]);
  });

  it('两档难度、每日次数和奖励随通关次数衰减', () => {
    expect(DUNGEON.dailyAttempts).toBe(5);
    expect(DUNGEON.partySize).toBe(4);
    expect(DUNGEON_DIFFICULTY_DEFS.normal.minLevel).toBeLessThan(DUNGEON_DIFFICULTY_DEFS.hard.minLevel);
    expect(DUNGEON_DIFFICULTY_DEFS.hard.bossHp).toBeGreaterThan(DUNGEON_DIFFICULTY_DEFS.normal.bossHp);
    expect(DUNGEON_DIFFICULTY_DEFS.hard.bossDamageFactor).toBeGreaterThan(DUNGEON_DIFFICULTY_DEFS.normal.bossDamageFactor);
    const first = dungeonRewardFor('normal', 0);
    const second = dungeonRewardFor('normal', 1);
    expect(first.gold).toBe(DUNGEON_DIFFICULTY_DEFS.normal.gold);
    expect(first.xp).toBe(DUNGEON_DIFFICULTY_DEFS.normal.xp);
    expect(second.gold).toBeLessThan(first.gold);
    expect(second.xp).toBeLessThan(first.xp);
    expect(second.items.length).toBe(first.items.length);
    for (const stack of second.items) expect(stack.count).toBeGreaterThanOrEqual(1);
    const hardFirst = dungeonRewardFor('hard', 0);
    expect(hardFirst.gold).toBeGreaterThan(first.gold);
    expect(hardFirst.items.some(i => i.item === 'refined_iron')).toBe(true);
    for (const stack of first.items) expect(stack.count).toBeGreaterThan(0);
  });

  it('六波精英加三位首领、技能循环和提示文案完整', () => {
    expect(DUNGEON.timeLimitMs).toBe(25 * 60_000);
    expect(DUNGEON_ROOMS).toHaveLength(9);
    expect(DUNGEON_WAVES).toHaveLength(6);
    for (const wave of DUNGEON_WAVES) {
      expect(wave.monsters.length).toBeGreaterThanOrEqual(4);
      expect(wave.monsters.some(m => m.elite)).toBe(true);
    }
    expect(DUNGEON_BOSSES).toHaveLength(3);
    expect(DUNGEON_BOSS).toBe(DUNGEON_BOSSES[2]);
    expect(DUNGEON_BOSS.name).toContain('未归守将');
    expect(DUNGEON_BOSSES.map(b => b.level)).toEqual([20, 22, 24]);
    expect(DUNGEON_BOSSES.map(b => b.room)).toEqual([6, 7, 8]);
    expect(new Set(DUNGEON_BOSSES.map(b => b.id)).size).toBe(3);
    for (const boss of DUNGEON_BOSSES) {
      expect(new Set(boss.skillSequence)).toEqual(new Set(['slam', 'breath', 'chains']));
      expect(boss.shieldThresholds.length).toBeGreaterThan(0);
      for (let i = 1; i < boss.shieldThresholds.length; i++) expect(boss.shieldThresholds[i]).toBeLessThan(boss.shieldThresholds[i - 1]);
      expect(dungeonAllowsPoint(boss.point.x, boss.point.z)).toBe(true);
      for (const add of [...boss.phase2Adds, ...boss.phase3Adds]) expect(dungeonAllowsPoint(add.point.x, add.point.z)).toBe(true);
    }
    expect(DUNGEON_BOSSES[0].shieldThresholds).toEqual([0.5]);
    expect(DUNGEON_BOSSES[1].shieldThresholds).toEqual([0.62, 0.28]);
    expect(DUNGEON_BOSSES[2].shieldThresholds).toEqual([0.66, 0.33]);
    expect(DUNGEON_BOSSES[1].phase2Adds.length).toBe(2);
    expect(DUNGEON_BOSSES[1].phase3Adds.length).toBe(3);
    expect(DUNGEON_BOSSES[2].phase2Adds.length).toBe(2);
    expect(DUNGEON_BOSSES[2].phase3Adds.length).toBe(3);
    expect(dungeonBossSkillText('chains', '阿青')).toContain('阿青');
    expect(dungeonBossSkillText('chains')).toContain('分摊');
    expect(dungeonBossSkillText('slam')).toContain('裂地');
    expect(dungeonBossSkillText('breath')).toContain('灰潮');
    expect(dungeonBossSkillText('summon')).toContain('壁垒');
    expect(dungeonBossSkillText('summon', undefined, DUNGEON_BOSSES[0].name)).toContain(DUNGEON_BOSSES[0].name);
    expect(DUNGEON_ARENA.radius).toBeLessThan(DUNGEON_ARENA.moveRadius);
    expect(DUNGEON_ARENA.entry.z).not.toBe(DUNGEON_ARENA.center.z);
    for (const wave of DUNGEON_WAVES) for (const spawn of wave.monsters) expect(dungeonAllowsPoint(spawn.point.x, spawn.point.z)).toBe(true);
    expect(dungeonAllowsPoint(DUNGEON_ARENA.center.x, DUNGEON_ARENA.center.z)).toBe(true);
    expect(dungeonAllowsPoint(0, 0)).toBe(false);
  });
});





import { describe, expect, it } from 'vitest';
import {
  COSMETICS, ROGUE, ROGUE_BOONS, appearanceAvailable, cosmeticDef, decodeClientMsg, emptyRogueBoons,
  defaultAppearance, pickRogueReward, readAppearance, rogueBoonDamageMultiplier, rogueBoonDamageTakenMultiplier,
  roguePartyHpScale, rollRogueChoices, sameAppearance, sameBaseAppearance,
} from '../src';

describe('百相戏台共享规则与幻化外观', () => {
  it('外观存档读写并保留幻化字段，旧存档仍可读取', () => {
    const base = defaultAppearance('male', 'regular');
    const legacy = readAppearance(base);
    expect(legacy).toMatchObject(base);
    expect(legacy?.cosmeticUnlocks).toBeUndefined();

    const parsed = readAppearance({
      ...base, skinTone: 'skin-3',
      cosmeticWeapon: 'ember_flow', cosmeticBody: 'aurora_ribbon', cosmeticUnlocks: ['aurora_ribbon', 'ember_flow', 'bad', 3],
    });
    expect(parsed?.cosmeticWeapon).toBe('ember_flow');
    expect(parsed?.cosmeticBody).toBe('aurora_ribbon');
    expect(parsed?.cosmeticUnlocks).toEqual(['ember_flow', 'aurora_ribbon']);
    expect(appearanceAvailable(parsed!)).toBe(true);

    // 槽位不匹配的编号被丢弃；人物冷却判断只看本体造型。
    expect(readAppearance({ ...base, cosmeticWeapon: 'aurora_ribbon' })?.cosmeticWeapon).toBeUndefined();
    const a = { ...base };
    const b = { ...a, cosmeticWeapon: 'ember_flow', cosmeticUnlocks: ['ember_flow'] };
    expect(sameBaseAppearance(a, b)).toBe(true);
    expect(sameAppearance(a, b)).toBe(false);
    expect(sameAppearance(b, { ...b, cosmeticUnlocks: [...b.cosmeticUnlocks] })).toBe(true);
  });

  it('幻化目录、戏签倍率与三选一规则', () => {
    expect(COSMETICS.filter(c => c.slot === 'weapon').length).toBeGreaterThanOrEqual(4);
    expect(COSMETICS.filter(c => c.slot === 'body').length).toBeGreaterThanOrEqual(2);
    expect(cosmeticDef('ember_flow', 'weapon')?.name).toBe('赤烬流火');
    expect(cosmeticDef('ember_flow', 'body')).toBeUndefined();

    const boons = { ...emptyRogueBoons(), flame: 2, guard: 4, frenzy: 1 };
    expect(rogueBoonDamageMultiplier(boons)).toBeCloseTo(1 + 0.18 * 2 + 0.30, 5);
    expect(rogueBoonDamageTakenMultiplier(boons)).toBeCloseTo(1 - 0.12 * 4 + 0.15, 5);
    expect(rogueBoonDamageTakenMultiplier({ ...emptyRogueBoons(), guard: 99 })).toBeCloseTo(0.52, 5);

    // 已叠满的坚壁、余烬不再出现，三枚不重复。
    for (let i = 0; i < 20; i++) {
      const choices = rollRogueChoices({ ...emptyRogueBoons(), guard: 4, ember: 3 });
      expect(choices).toHaveLength(3);
      expect(new Set(choices).size).toBe(3);
      expect(choices).not.toContain('guard');
      expect(choices).not.toContain('ember');
      expect(choices.every(id => ROGUE_BOONS.some(def => def.id === id))).toBe(true);
    }
    expect(ROGUE.totalStages).toBe(ROGUE.battleStages + 1);
    expect(roguePartyHpScale(4)).toBeGreaterThan(roguePartyHpScale(1) * 4);
  });

  it('通关幻化优先挑所有人都未拥有的，其次至少一人未拥有', () => {
    const [first, second] = COSMETICS;
    const reward = pickRogueReward(COSMETICS, [[first.id], [second.id]]);
    expect(reward).not.toBeNull();
    expect(reward!.id).not.toBe(first.id);
    expect(reward!.id).not.toBe(second.id);
    const partial = pickRogueReward([first, second], [[first.id, second.id], [second.id]]);
    expect(partial?.id).toBe(first.id);
    expect(pickRogueReward(COSMETICS, [COSMETICS.map(c => c.id)])).toBeNull();
  });

  it('协议严格校验戏台消息，客户端外观不能注入幻化解锁', () => {
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueSync' }))).toEqual({ t: 'rogueSync' });
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueEnter' }))).toEqual({ t: 'rogueEnter' });
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueLeave' }))).toEqual({ t: 'rogueLeave' });
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueChoice', choice: 'flame' }))).toEqual({ t: 'rogueChoice', choice: 'flame' });
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueChoice', choice: 'unknown' }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueChoice', choice: 'flame', x: 1 }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueCosmetic', slot: 'weapon', id: 'ember_flow' }))).toEqual({ t: 'rogueCosmetic', slot: 'weapon', id: 'ember_flow' });
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueCosmetic', slot: 'weapon', id: null }))).toEqual({ t: 'rogueCosmetic', slot: 'weapon', id: null });
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueCosmetic', slot: 'head', id: null }))).toBeNull();
    expect(decodeClientMsg(JSON.stringify({ t: 'rogueCosmetic', slot: 'weapon', id: 'bad' }))).toBeNull();

    const base = defaultAppearance('male', 'regular');
    const decoded = decodeClientMsg(JSON.stringify({
      t: 'changeAppearance',
      appearance: {
        ...base,
        cosmeticWeapon: 'ember_flow', cosmeticUnlocks: ['ember_flow', 'frost_lotus'],
      },
    }));
    expect(decoded).toEqual({ t: 'changeAppearance', appearance: base });
  });
});
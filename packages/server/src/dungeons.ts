import {
  COSMETICS, DUNGEON, DUNGEON_ARENA, DUNGEON_BOSSES, DUNGEON_DIFFICULTIES, DUNGEON_DIFFICULTY_DEFS,
  DUNGEON_ROOMS, DUNGEON_WAVES, dungeonBossSkillText, dungeonClearScale,
  dungeonPartyDamageScale, dungeonPartyHpScale, dungeonRewardFor,
  ROGUE, ROGUE_ARENAS, ROGUE_BOONS, ROGUE_ENCOUNTERS, ROGUE_FINAL_ROOM, emptyRogueBoons,
  pickRogueReward, rogueBoonDamageMultiplier, rogueBoonDamageTakenMultiplier, rogueBoonDef,
  rogueBossDef, rogueEncounterDef, roguePartyDamageScale, roguePartyHpScale, rollRogueChoices,
} from '@mmo/shared';
import type {
  BossCast, CharacterClass, CosmeticSlot, DungeonBossDef, DungeonDifficulty, DungeonErrorReason, DungeonInfo,
  DungeonMemberView, DungeonOption, DungeonRecord, DungeonRewardView, DungeonSessionView, Point,
  RogueBoonId, RogueBoons, RogueChoiceView, RogueErrorReason, RogueInfo, RoguePhase, RogueRecord,
  RogueRewardView, RogueSessionView,
} from '@mmo/shared';
import type { Monster, Player } from './entity';
import type { World } from './world';

/** 进入副本时四名成员在入口附近的站位，避免叠在同一个落点上。 */
const ENTRY_SLOTS: readonly Point[] = [
  { x: 0, z: 0 }, { x: 1.6, z: 0.9 }, { x: -1.6, z: 0.9 }, { x: 0, z: 1.8 },
];
const ENTRY_RADIUS = 34;
const DAY_MS = 24 * 60 * 60_000;

interface SessionMember {
  characterId: number;
  name: string;
  classId: CharacterClass;
  level: number;
  returnPos: Point;
  reward?: DungeonRewardView;
}

interface DungeonSession {
  /** 写入实体 trialId 的隔离编号，和展示用 id 一致。 */
  id: number;
  difficulty: DungeonDifficulty;
  phase: 'waves' | 'boss' | 'cleared' | 'failed';
  startedAt: number;
  endsAt: number;
  members: Map<number, SessionMember>;
  /** 当前波次（0 起）；等于总波数时表示守军清完，等待首位首领出场。 */
  waveIndex: number;
  waveIds: Set<number>;
  nextSpawnAt: number;
  /** 当前首领序号（0 起），依次推进到最终首领。 */
  bossIndex: number;
  bossId?: number;
  bossStage: 1 | 2 | 3;
  /** 已击破护盾的阶段编号，用于区分 66% 与 33% 两次召唤。 */
  shieldBrokenStage: number;
  pendingSummon: 2 | 3 | null;
  shieldAdds: Set<number>;
  skillStep: number;
  nextSkillAt: number;
  soloReviveUsed: boolean;
  /** 单人首次倒地后的复活时刻，用于区分“等待复活”和“复活后再次倒地”。 */
  soloReviveAt?: number;
  notice?: string;
  noticeUntil?: number;
  outcomeAt?: number;
  reason?: string;
  publishAt: number;
}

interface DailyState {
  key: string;
  attempts: Map<number, number>;
  clears: Map<number, number>;
}

interface RogueMember {
  characterId: number;
  name: string;
  classId: CharacterClass;
  level: number;
  returnPos: Point;
}

interface RogueStagePlan {
  arena: number;
  encounterId: string;
}

interface RogueSession {
  id: number;
  phase: RoguePhase;
  startedAt: number;
  endsAt: number;
  members: Map<number, RogueMember>;
  /** 前五幕的戏台与小怪群计划；终幕固定未归之门。 */
  plan: RogueStagePlan[];
  stageIndex: number;
  arenaIndex: number;
  bossIndex: number;
  boons: RogueBoons;
  lives: number;
  draftChoices: RogueBoonId[];
  draftDeadline?: number;
  stageIds: Set<number>;
  bossId?: number;
  bossShieldBroken: boolean;
  pendingSummon: boolean;
  shieldAdds: Set<number>;
  skillStep: number;
  nextSkillAt: number;
  nextSpawnAt: number;
  wipePending: boolean;
  notice?: string;
  noticeUntil?: number;
  outcomeAt?: number;
  reason?: string;
  reward?: RogueRewardView;
  publishAt: number;
}

interface TrialContribution {
  characterId: number;
  damage: number;
  score: number;
}

/** 服务端唯一管理副本会话的地方：入口校验、波次、首领脚本、结算与隔离。 */
export class DungeonManager {
  private readonly sessions = new Map<number, DungeonSession>();
  private readonly rogueSessions = new Map<number, RogueSession>();
  private readonly byCharacter = new Map<number, number>();
  private readonly rogueByCharacter = new Map<number, number>();
  private readonly records: Record<DungeonDifficulty, DungeonRecord[]> = { normal: [], hard: [] };
  private readonly rogueRecords: RogueRecord[] = [];
  private nextSessionId = 1;
  private day: DailyState = { key: '', attempts: new Map(), clears: new Map() };

  constructor(private readonly world: World) {}

  get activeCount(): number {
    return this.sessions.size + this.rogueSessions.size;
  }

  // ---- 入口与面板 ----

  sync(playerId: number): void {
    const p = this.world.players.get(playerId);
    if (p) this.sendInfo(p, this.world.now);
  }

  enter(playerId: number, difficulty: DungeonDifficulty, now: number): void {
    const p = this.world.players.get(playerId);
    if (!p) return;
    const reject = (reason: DungeonErrorReason) => {
      p.conn.send({ t: 'dungeonError', reason });
      this.sendInfo(p, now);
      return;
    };
    const group = this.entryGroup(p);
    const problem = this.entryProblem(p, difficulty, group, now);
    if (problem) { reject(problem); return; }
    const day = this.ensureDay();
    const id = this.nextSessionId++;
    const session: DungeonSession = {
      id, difficulty, phase: 'waves', startedAt: now, endsAt: now + DUNGEON.timeLimitMs,
      members: new Map(),
      waveIndex: 0, waveIds: new Set(), nextSpawnAt: now + DUNGEON.firstWaveDelayMs, bossIndex: 0,
      bossStage: 1, shieldBrokenStage: 0, pendingSummon: null, shieldAdds: new Set(),
      skillStep: 0, nextSkillAt: 0, soloReviveUsed: false,
      notice: `${DUNGEON.name}开启：穿过 ${DUNGEON_WAVES.length} 处守军旧地，连破 ${DUNGEON_BOSSES.length} 位未归首领。`, noticeUntil: now + 5_000, publishAt: 0,
    };
    const entry = DUNGEON_ARENA.entry;
    const placed: Array<{ p: Player; x: number; z: number }> = [];
    group.forEach((member, index) => {
      const slot = ENTRY_SLOTS[index % ENTRY_SLOTS.length];
      const dest = { x: entry.x + slot.x, z: entry.z + slot.z };
      session.members.set(member.characterId, {
        characterId: member.characterId, name: member.name, classId: member.classId,
        level: member.level, returnPos: { x: member.x, z: member.z },
      });
      day.attempts.set(member.characterId, (day.attempts.get(member.characterId) ?? 0) + 1);
      this.byCharacter.set(member.characterId, id);
      this.world.trialEnter(member, id, dest.x, dest.z, now);
      placed.push({ p: member, x: dest.x, z: dest.z });
    });
    this.sessions.set(id, session);
    this.publish(session, now);
    for (const { p: member, x, z } of placed) this.sendInfo(member, now, { x, z });
  }

  leave(playerId: number, now: number): void {
    const p = this.world.players.get(playerId);
    if (!p) return;
    const session = this.sessionOf(p.characterId);
    if (!session) { p.conn.send({ t: 'dungeonError', reason: 'notInTrial' }); return; }
    this.exitMember(session, p, now, '离开');
  }

  /** 断线或下线：退出副本会话并回到原位置；副本仍由其余队友继续。 */
  handleDisconnect(p: Player, now: number): void {
    if (p.trialId === undefined) return;
    const rogue = this.rogueSessions.get(p.trialId);
    if (rogue) { this.exitRogueMember(rogue, p, now, '断线'); return; }
    const session = this.sessionOf(p.characterId);
    if (!session) {
      if (p.trialId !== undefined) {
        const returnPos = this.findReturnPos(p.characterId);
        this.world.trialReturn(p, p.trialId, returnPos.x, returnPos.z, now);
      }
      return;
    }
    this.exitMember(session, p, now, '断线');
  }

  handleLeave(p: Player, now: number): void {
    if (p.trialId === undefined) return;
    const rogue = this.rogueSessions.get(p.trialId);
    if (rogue) { this.exitRogueMember(rogue, p, now, '下线'); return; }
    const session = this.sessionOf(p.characterId);
    if (!session) {
      const returnPos = this.findReturnPos(p.characterId);
      this.world.trialReturn(p, p.trialId, returnPos.x, returnPos.z, now);
      return;
    }
    this.exitMember(session, p, now, '下线');
  }

  private findReturnPos(characterId: number): Point {
    // 会话丢失时的兜底落点：副本入口外侧，保证仍在可走的开阔地。
    for (const session of this.sessions.values()) {
      const m = session.members.get(characterId);
      if (m) return m.returnPos;
    }
    return { x: DUNGEON_ARENA.entry.x, z: DUNGEON_ARENA.entry.z + 2 };
  }

  private exitMember(session: DungeonSession, p: Player, now: number, verb: string): void {
    const member = session.members.get(p.characterId);
    if (!member) return;
    const clearedReward = session.phase === 'cleared' ? member.reward : undefined;
    session.members.delete(p.characterId);
    this.byCharacter.delete(p.characterId);
    if (p.trialId === session.id) this.world.trialReturn(p, session.id, member.returnPos.x, member.returnPos.z, now);
    if (clearedReward) this.world.grantDungeonReward(p, clearedReward, now);
    this.sendInfo(p, now, p.disconnectedUntil === null ? member.returnPos : undefined);
    if (!session.members.size) {
      this.dismiss(session);
      return;
    }
    if (session.phase === 'waves' || session.phase === 'boss') {
      this.setNotice(session, `${member.name} ${verb}了副本，队伍仍在继续。`, now, 3_500);
      this.publish(session, now);
    }
    session.publishAt = 0;
  }

  private entryGroup(p: Player): Player[] {
    const party = this.world.parties.partyOf(p.characterId);
    if (!party) return [p];
    const members = [...this.world.parties.members(p.characterId)];
    return members.length ? members : [p];
  }

  private entryProblem(p: Player, difficulty: DungeonDifficulty, group: Player[], now: number): DungeonErrorReason | null {
    if (p.trialId !== undefined) return 'inTrial';
    if (p.dead) return 'dead';
    if (this.world.dungeonBusy(p, now)) return 'busy';
    const party = this.world.parties.partyOf(p.characterId);
    if (party && party.leaderId !== p.characterId) return 'notLeader';
    if (party && party.members.some(m => m.offlineAt !== null || !this.world.characters.has(m.characterId))) return 'partyMemberIneligible';
    if (group.length > DUNGEON.partySize) return 'partyTooLarge';
    if (party && group.length !== party.members.length) return 'partyMemberIneligible';
    if (!party && group.length !== 1) return 'partyTooLarge';
    const entry = DUNGEON_ARENA.entry;
    if (Math.hypot(p.x - entry.x, p.z - entry.z) > ENTRY_RADIUS) return 'busy';
    const def = DUNGEON_DIFFICULTY_DEFS[difficulty];
    const day = this.ensureDay();
    if (p.level < def.minLevel) return 'levelTooLow';
    if ((day.attempts.get(p.characterId) ?? 0) >= DUNGEON.dailyAttempts) return 'attemptsExhausted';
    for (const member of group) {
      if (member === p) continue;
      if (member.dead || member.trialId !== undefined || this.world.dungeonBusy(member, now)) return 'partyMemberIneligible';
      if (Math.hypot(member.x - entry.x, member.z - entry.z) > ENTRY_RADIUS) return 'partyMemberIneligible';
      if (member.level < def.minLevel) return 'partyMemberIneligible';
      if ((day.attempts.get(member.characterId) ?? 0) >= DUNGEON.dailyAttempts) return 'partyMemberIneligible';
    }
    return null;
  }

  private ensureDay(): DailyState {
    const key = dayKey(this.world.wallNow);
    if (this.day.key !== key) this.day = { key, attempts: new Map(), clears: new Map() };
    return this.day;
  }

  sendInfo(p: Player, now: number, teleport?: Point): void {
    p.conn.send({ t: 'dungeonState', info: this.infoFor(p, now, teleport) });
  }

  infoFor(p: Player, now: number, teleport?: Point): DungeonInfo {
    const day = this.ensureDay();
    const party = this.world.parties.partyOf(p.characterId);
    const group = this.entryGroup(p);
    const difficultyOptions = {} as Record<DungeonDifficulty, DungeonOption>;
    for (const diff of DUNGEON_DIFFICULTIES) {
      const problem = this.entryProblem(p, diff, group, now);
      difficultyOptions[diff] = problem ? { ok: false, problem } : { ok: true };
    }
    const session = this.sessionOf(p.characterId);
    const attempts = day.attempts.get(p.characterId) ?? 0;
    const clears = day.clears.get(p.characterId) ?? 0;
    const pick: DungeonRecord[] = [...this.records.normal, ...this.records.hard]
      .sort((a, b) => a.elapsedMs - b.elapsedMs).slice(0, 6);
    const info: DungeonInfo = {
      partySize: group.length,
      inParty: !!party,
      leader: !party || party.leaderId === p.characterId,
      day: { attempts, clears, limit: DUNGEON.dailyAttempts, scale: dungeonClearScale(clears) },
      options: difficultyOptions,
      ...(session ? { session: this.sessionView(session, p, now) } : {}),
      records: pick,
      ...(teleport ? { teleport: { x: teleport.x, z: teleport.z } } : {}),
    };
    return info;
  }

  private sessionView(session: DungeonSession, p: Player, now: number): DungeonSessionView {
    const def = DUNGEON_DIFFICULTY_DEFS[session.difficulty];
    const waveDef = DUNGEON_WAVES[Math.min(session.waveIndex, DUNGEON_WAVES.length - 1)];
    const boss = session.bossId !== undefined ? this.world.monstersById.get(session.bossId) : undefined;
    const party = this.world.parties.partyOf(p.characterId);
    const members: DungeonMemberView[] = [];
    for (const member of session.members.values()) {
      const mp = this.world.characters.get(member.characterId);
      members.push({
        name: member.name, level: member.level, classId: member.classId,
        dead: !mp || mp.dead, online: !!mp && mp.disconnectedUntil === null,
        ...(party?.leaderId === member.characterId ? { leader: true } : {}),
      });
    }
    const bossDef = this.bossDef(session);
    let phase = session.phase;
    let waveName = '';
    let waveHint = '';
    if (phase === 'waves') {
      if (session.waveIndex >= DUNGEON_WAVES.length) {
        const first = DUNGEON_BOSSES[0];
        waveName = '首领到来';
        waveHint = `${first.name}将在${DUNGEON_ROOMS[first.room].name}现身，调整站位准备迎战。`;
      } else {
        waveName = waveDef.name;
        waveHint = waveDef.hint;
      }
    } else if (phase === 'boss') {
      if (!boss) {
        const room = DUNGEON_ROOMS[bossDef.room];
        waveName = `下一首领 · ${bossDef.name}`;
        waveHint = `${bossDef.name}即将在${room.name}现身，恢复与整队，准备迎战。`;
      } else {
        waveName = bossDef.name;
        waveHint = boss?.trialShield
          ? '首领的壁垒尚未击破：先消灭全部护卫，才能对它造成伤害。'
          : `分散躲避${bossDef.skills.slam.name}与${bossDef.skills.breath.name}；被${bossDef.skills.chains.name}点名的成员靠近队友分摊。`;
      }
    } else if (phase === 'cleared') {
      waveName = '已通关';
      waveHint = '最终首领已倒下。拾取地上的战利品，随后自动返回入口。';
    } else {
      waveName = '试炼失败';
      waveHint = session.reason ?? '队伍未能完成本次试炼。';
    }
    const own = session.members.get(p.characterId);
    const view: DungeonSessionView = {
      id: session.id,
      difficulty: session.difficulty,
      difficultyName: def.name,
      phase,
      wave: Math.min(session.waveIndex + 1, DUNGEON_WAVES.length),
      totalWaves: DUNGEON_WAVES.length,
      waveName,
      waveHint,
      remainingMs: Math.max(0, session.endsAt - now),
      elapsedMs: Math.max(0, now - session.startedAt),
      members,
      ...(session.notice && (session.noticeUntil ?? 0) > now ? { notice: session.notice } : {}),
      ...(own?.reward ? { reward: own.reward } : {}),
      ...(session.reason ? { reason: session.reason } : {}),
      ...(session.outcomeAt !== undefined ? { returnInMs: Math.max(0, session.outcomeAt - now) } : {}),
    };
    if (boss && boss.inWorld && !boss.dead) {
      view.boss = {
        id: boss.id, name: boss.name, hp: boss.hp, maxHp: boss.maxHp,
        phase: session.bossStage, maxPhase: (bossDef.shieldThresholds.length + 1) as 2 | 3,
        index: session.bossIndex + 1, total: DUNGEON_BOSSES.length,
        shielded: !!boss.trialShield, adds: session.shieldAdds.size,
      };
    }
    return view;
  }

  // ---- 每帧推进 ----

  tick(now: number): void {
    if (!this.sessions.size && !this.rogueSessions.size) return;
    for (const session of [...this.sessions.values()]) {
      if (!this.sessions.has(session.id)) continue;
      this.tickSession(session, now);
    }
    for (const session of [...this.rogueSessions.values()]) {
      if (!this.rogueSessions.has(session.id)) continue;
      this.tickRogue(session, now);
    }
  }

  private tickSession(session: DungeonSession, now: number): void {
    if (session.notice && (session.noticeUntil ?? 0) <= now) {
      session.notice = undefined; session.noticeUntil = undefined;
    }
    if (session.phase === 'cleared' || session.phase === 'failed') {
      if (now >= (session.outcomeAt ?? now)) this.finalize(session, now);
      else if (now >= session.publishAt) this.publish(session, now);
      return;
    }
    if (now >= session.endsAt) {
      const minutes = Math.round(DUNGEON.timeLimitMs / 60_000);
      this.fail(session, now, `时间已到：未能在 ${minutes} 分钟内击败未归守将。`);
      return;
    }
    const online = this.onlineMembers(session);
    if (!online.length) {
      // 所有成员都已离场（断线、下线或离开），清理会话。
      this.dismiss(session);
      return;
    }
    const alive = online.filter(p => !p.dead);
    if (!alive.length) {
      if (session.members.size === 1 && !session.soloReviveUsed) {
        session.soloReviveUsed = true;
        session.soloReviveAt = now + 3_000;
        const only = online[0];
        only.respawnAt = session.soloReviveAt;
        this.setNotice(session, `余烬重燃：${only.name} 将在 3 秒后独自复活（本次试炼仅一次）。`, now, 3_500);
      } else if (session.members.size === 1 && session.soloReviveAt !== undefined && online[0]?.dead) {
        // 单人首次复活读秒中；到点后在这里直接复活（tick 会先于玩家循环执行）。
        if (now >= session.soloReviveAt) {
          session.soloReviveAt = undefined;
          if (!this.reviveFromTick(online[0], now)) {
            this.fail(session, now, '独自倒在了未归守军面前，试炼失败。');
            return;
          }
        }
      } else {
        this.fail(session, now, session.members.size === 1 ? '独自倒在了未归守军面前，试炼失败。' : '全员倒地，试炼失败。');
        return;
      }
    }

    if (session.phase === 'waves') this.tickWaves(session, now);
    else if (session.phase === 'boss') this.tickBoss(session, now);

    if (now >= session.publishAt) this.publish(session, now);
  }

  private onlineMembers(session: DungeonSession): Player[] {
    const out: Player[] = [];
    for (const member of session.members.values()) {
      const p = this.world.characters.get(member.characterId);
      if (p && p.disconnectedUntil === null) out.push(p);
    }
    return out;
  }

  private tickWaves(session: DungeonSession, now: number): void {
    if (session.waveIndex >= DUNGEON_WAVES.length) {
      if (now >= session.nextSpawnAt) this.spawnBoss(session, now);
      return;
    }
    if (!session.waveIds.size) {
      if (now >= session.nextSpawnAt) this.spawnWave(session, session.waveIndex, now);
      return;
    }
    let alive = 0;
    for (const id of session.waveIds) {
      const m = this.world.monstersById.get(id);
      if (m && m.inWorld && !m.dead) alive++;
    }
    if (alive > 0) return;
    session.waveIds.clear();
    if (session.waveIndex + 1 >= DUNGEON_WAVES.length) {
      session.waveIndex = DUNGEON_WAVES.length;
      session.bossIndex = 0;
      session.nextSpawnAt = now + DUNGEON.bossIntervalMs;
      const first = DUNGEON_BOSSES[0];
      this.setNotice(session, `${DUNGEON_WAVES.length} 处守军已被击退，${first.name}将在${DUNGEON_ROOMS[first.room].name}现身！`, now, 4_500);
      session.publishAt = 0;
      return;
    }
    session.waveIndex++;
    session.nextSpawnAt = now + DUNGEON.waveIntervalMs;
    const delay = Math.max(1, Math.round(DUNGEON.waveIntervalMs / 1000));
    const nextRoom = DUNGEON_ROOMS[session.waveIndex];
    this.setNotice(session, `${delay} 秒后下一波守军将在${nextRoom?.name ?? '下一区域'}出现：${DUNGEON_WAVES[session.waveIndex].name}。`, now, 3_600);
    session.publishAt = 0;
  }

  private spawnWave(session: DungeonSession, index: number, now: number): void {
    const wave = DUNGEON_WAVES[index];
    if (!wave) return;
    const def = DUNGEON_DIFFICULTY_DEFS[session.difficulty];
    const partyHp = dungeonPartyHpScale(session.members.size);
    const partyDamage = dungeonPartyDamageScale(session.members.size);
    session.waveIds.clear();
    for (const spec of wave.monsters) {
      const id = this.world.spawnMonster(spec.point.x, spec.point.z, spec.kind, spec.level, null, !!spec.elite, false, {
        trialId: session.id, customName: spec.name,
        hpMultiplier: (spec.hpMultiplier ?? 1) * def.hpMultiplier * partyHp,
        damageMultiplier: (spec.damageMultiplier ?? 1) * def.damageMultiplier * partyDamage,
        aggroRadius: 14,
      });
      session.waveIds.add(id);
    }
    const room = DUNGEON_ROOMS[index];
    this.setNotice(session, `${room?.name ?? '守军区域'} · ${wave.name}：${wave.hint}`, now, 4_500);
    session.publishAt = 0;
  }

  private bossDef(session: DungeonSession): DungeonBossDef {
    return DUNGEON_BOSSES[Math.max(0, Math.min(DUNGEON_BOSSES.length - 1, session.bossIndex))];
  }

  private spawnBoss(session: DungeonSession, now: number): void {
    const def = DUNGEON_DIFFICULTY_DEFS[session.difficulty];
    const bossDef = this.bossDef(session);
    const scale = dungeonPartyHpScale(session.members.size);
    const id = this.world.spawnMonster(bossDef.point.x, bossDef.point.z, bossDef.kind,
      bossDef.level, null, true, false, {
        trialId: session.id, customName: bossDef.name,
        bossHp: Math.max(1, Math.round(def.bossHp * bossDef.hpFactor * scale)),
        // 精英模板自带 1.2 倍伤害；这里除回去，使首领普攻精确等于基础伤害 × 首领倍率 × bossDamageFactor × 人数系数。
        damageMultiplier: (def.bossDamageFactor * bossDef.damageFactor / 1.2) * dungeonPartyDamageScale(session.members.size),
        aggroRadius: bossDef.aggroRadius,
        attackIntervalMs: 1_800,
      });
    const boss = this.world.monstersById.get(id);
    if (boss) boss.trialShield = false;
    session.phase = 'boss';
    session.bossId = id;
    session.waveIds.clear();
    session.bossStage = 1;
    session.shieldBrokenStage = 0;
    session.pendingSummon = null;
    session.shieldAdds.clear();
    session.skillStep = 0;
    session.nextSkillAt = now + 3_500;
    const room = DUNGEON_ROOMS[bossDef.room];
    this.setNotice(session, `${room.name} · ${bossDef.name}现身（${session.bossIndex + 1}/${DUNGEON_BOSSES.length}）：分散站位，准备迎战！`, now, 4_500);
    session.publishAt = 0;
  }

  private tickBoss(session: DungeonSession, now: number): void {
    if (session.bossId === undefined) {
      if (now >= session.nextSpawnAt) this.spawnBoss(session, now);
      return;
    }
    const boss = this.world.monstersById.get(session.bossId);
    if (!boss || !boss.inWorld || boss.dead) return;
    const bossDef = this.bossDef(session);
    const ratio = boss.hp / boss.maxHp;
    const thresholds = bossDef.shieldThresholds;
    // 按配置的护盾阈值依次读条、套盾并召唤护卫；最终首领为 66% / 33% 两次。
    if (session.bossStage === 1 && ratio <= thresholds[0] && !session.pendingSummon && !boss.bossCast) {
      this.beginSummon(session, boss, 2, now);
    } else if (session.bossStage === 2 && thresholds.length > 1 && session.shieldBrokenStage >= 2
      && ratio <= thresholds[1] && !session.pendingSummon && !boss.bossCast) {
      this.beginSummon(session, boss, 3, now);
    }
    // 预警到点结算。
    if (boss.bossCast && now >= boss.bossCast.resolvesAt) {
      const cast = boss.bossCast;
      boss.bossCast = null;
      this.broadcastCast(session, boss.id, null);
      this.resolveBossCast(session, boss, cast, now);
    }
    if (!boss.inWorld || boss.dead) return;
    // 引导技能、护盾阶段不开始新一轮技能。
    if (boss.bossCast || boss.trialShield || session.pendingSummon || boss.ai !== 'chase') return;
    if (now >= session.nextSkillAt) this.castBossSkill(session, boss, now);
  }

  private beginSummon(session: DungeonSession, boss: Monster, stage: 2 | 3, now: number): void {
    if (boss.bossCast || boss.trialShield) return;
    session.pendingSummon = stage;
    const bossDef = this.bossDef(session);
    const skill = bossDef.skills.summon;
    const cast: BossCast = {
      skill: 'summon', x: boss.x, z: boss.z, yaw: 0, resolvesAt: now + skill.warningMs,
      radius: skill.radius, warningMs: skill.warningMs,
    };
    boss.bossCast = cast;
    boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
    session.nextSkillAt = cast.resolvesAt + 2_500;
    this.broadcastCast(session, boss.id, cast);
    this.setNotice(session, stage === 2
      ? `${bossDef.skills.summon.name}升起：先击败召唤出的护卫，才能再次伤到${bossDef.name}！`
      : `最后的${bossDef.skills.summon.name}升起：击败所有召唤护卫，击碎最后的守护！`, now, 3_000);
    session.publishAt = 0;
  }

  private castBossSkill(session: DungeonSession, boss: Monster, now: number): void {
    const def = DUNGEON_DIFFICULTY_DEFS[session.difficulty];
    const bossDef = this.bossDef(session);
    const sequence = bossDef.skillSequence;
    const skill = sequence[session.skillStep % sequence.length];
    session.skillStep++;
    if (skill === 'slam') {
      const s = bossDef.skills.slam;
      const cast: BossCast = {
        skill: 'slam', x: boss.x, z: boss.z, yaw: 0, resolvesAt: now + s.warningMs,
        radius: s.radius, warningMs: s.warningMs,
      };
      boss.bossCast = cast;
      boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
      this.broadcastCast(session, boss.id, cast);
      this.setNotice(session, dungeonBossSkillText('slam', undefined, bossDef.name), now, s.warningMs);
    } else if (skill === 'breath') {
      const s = bossDef.skills.breath;
      const target = this.bossTarget(session, boss);
      const yaw = target ? Math.atan2(target.x - boss.x, target.z - boss.z) : 0;
      const cast: BossCast = {
        skill: 'breath', x: boss.x, z: boss.z, yaw, resolvesAt: now + s.warningMs,
        range: s.range, halfAngle: s.halfAngle, warningMs: s.warningMs,
      };
      boss.bossCast = cast;
      boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
      this.broadcastCast(session, boss.id, cast);
      this.setNotice(session, dungeonBossSkillText('breath', undefined, bossDef.name), now, s.warningMs);
    } else {
      const s = bossDef.skills.chains;
      const target = this.chainsTarget(session, boss);
      if (!target) { session.nextSkillAt = now + 1_500; return; }
      const cast: BossCast = {
        skill: 'chains', x: target.x, z: target.z, yaw: 0, resolvesAt: now + s.warningMs,
        radius: s.radius, warningMs: s.warningMs, targetId: target.id,
      };
      boss.bossCast = cast;
      boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
      this.broadcastCast(session, boss.id, cast);
      this.setNotice(session, dungeonBossSkillText('chains', target.name, bossDef.name), now, s.warningMs);
    }
    const interval = session.bossStage === 3 ? def.phase3SkillIntervalMs
      : session.bossStage === 2 ? def.phase2SkillIntervalMs : def.bossSkillIntervalMs;
    session.nextSkillAt = now + Math.round(interval * bossDef.skillIntervalFactor);
    session.publishAt = 0;
  }

  private bossTarget(session: DungeonSession, boss: Monster): Player | undefined {
    const direct = boss.targetId ? this.world.players.get(boss.targetId) : undefined;
    if (direct && direct.trialId === session.id && !direct.dead) return direct;
    const alive = this.onlineMembers(session).filter(p => !p.dead);
    return alive.length ? alive[0] : undefined;
  }

  /** 锁魂链优先点非当前普攻目标，促使队友分摊；单人只能点自己。 */
  private chainsTarget(session: DungeonSession, boss: Monster): Player | undefined {
    const alive = this.onlineMembers(session).filter(p => !p.dead);
    if (!alive.length) return undefined;
    if (alive.length === 1) return alive[0];
    const nonTank = alive.filter(p => p.id !== boss.targetId);
    const pool = nonTank.length ? nonTank : alive;
    return pool[session.skillStep % pool.length] ?? pool[0];
  }

  private resolveBossCast(session: DungeonSession, boss: Monster, cast: BossCast, now: number): void {
    const def = DUNGEON_DIFFICULTY_DEFS[session.difficulty];
    const bossDef = this.bossDef(session);
    if (cast.skill === 'summon') {
      const stage = session.pendingSummon ?? 2;
      session.pendingSummon = null;
      const adds = stage === 2 ? bossDef.phase2Adds : bossDef.phase3Adds;
      const partyHp = dungeonPartyHpScale(session.members.size);
      const partyDamage = dungeonPartyDamageScale(session.members.size);
      session.shieldAdds.clear();
      for (const add of adds) {
        const elite = 'elite' in add && add.elite === true;
        const id = this.world.spawnMonster(add.point.x, add.point.z, add.kind, add.level, null, elite, false, {
          trialId: session.id, customName: add.name,
          hpMultiplier: (add.hpMultiplier ?? 1) * def.hpMultiplier * partyHp,
          damageMultiplier: (add.damageMultiplier ?? 1) * def.damageMultiplier * partyDamage,
          aggroRadius: 30,
        });
        session.shieldAdds.add(id);
      }
      boss.trialShield = true;
      session.bossStage = stage;
      this.setNotice(session, stage === 2
        ? `${bossDef.skills.summon.name}升起：先击败全部召唤护卫，才能再次伤到${bossDef.name}！`
        : `最终壁垒升起：击败所有召唤护卫，击碎${bossDef.name}最后的守护！`, now, 4_500);
      // 护盾期间首领仍会普通攻击，但技能暂停。
      session.nextSkillAt = now + 3_000;
      session.publishAt = 0;
      return;
    }
    if (cast.skill === 'slam') {
      const s = bossDef.skills.slam;
      const radius = cast.radius ?? s.radius ?? 5;
      for (const p of this.onlineMembers(session)) {
        if (p.dead) continue;
        if (Math.hypot(p.x - cast.x, p.z - cast.z) > radius) continue;
        this.world.trialSkillDamage(boss, p, Math.round(boss.attackDamage * s.multiplier), now, { kind: 'ground' });
      }
      return;
    }
    if (cast.skill === 'breath') {
      const s = bossDef.skills.breath;
      const range = cast.range ?? s.range ?? 11;
      const halfAngle = cast.halfAngle ?? s.halfAngle ?? Math.PI / 5;
      const fx = Math.sin(cast.yaw), fz = Math.cos(cast.yaw);
      for (const p of this.onlineMembers(session)) {
        if (p.dead) continue;
        const dx = p.x - cast.x, dz = p.z - cast.z;
        const dist = Math.hypot(dx, dz);
        if (dist > range || dist < 0.01) continue;
        const dot = (dx * fx + dz * fz) / dist;
        const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
        // 玩家在射程内时按半角加一点边缘容差，近身时不会因角度抖动完全落空。
        if (angle > halfAngle + Math.atan2(0.45, Math.max(1, dist)) + 0.04) continue;
        this.world.trialSkillDamage(boss, p, Math.round(boss.attackDamage * s.multiplier), now, { kind: 'breath' });
      }
      return;
    }
    if (cast.skill === 'chains') {
      const s = bossDef.skills.chains;
      const radius = cast.radius ?? s.radius ?? 4;
      const inside = this.onlineMembers(session).filter(p =>
        !p.dead && Math.hypot(p.x - cast.x, p.z - cast.z) <= radius);
      if (!inside.length) {
        this.setNotice(session, '锁魂链落空：没有人留在锁定区域内。', now, 2_500);
        return;
      }
      const base = boss.attackDamage;
      if (inside.length === 1) {
        const solo = inside[0];
        const damage = Math.round(base * s.soloMultiplier);
        const dealt = this.world.trialSkillDamage(boss, solo, damage, now, { kind: 'ground', stunMs: s.stunMs });
        this.setNotice(session, dealt > 0
          ? `锁魂链只锁住了 ${solo.name}：独自承受重创并被眩晕！`
          : `${solo.name} 闪开了锁魂链。`, now, 3_000);
      } else {
        const total = base * s.shareTotalMultiplier;
        const per = Math.max(base * s.minPerTarget, total / inside.length);
        for (const member of inside) {
          this.world.trialSkillDamage(boss, member, Math.round(per), now, { kind: 'ground' });
        }
        this.setNotice(session, `锁魂链由 ${inside.length} 人共同分摊：每人承受 ${Math.round(per)} 点伤害。`, now, 3_000);
      }
    }
  }

  /** 带冷却与阶段加成的首领普通攻击系数已写在 attackDamage 里，这里只处理阶段转换。 */
  private onShieldAddKilled(session: DungeonSession, addId: number, now: number): void {
    if (!session.shieldAdds.delete(addId)) return;
    if (session.shieldAdds.size > 0) {
      session.publishAt = 0;
      return;
    }
    const boss = session.bossId !== undefined ? this.world.monstersById.get(session.bossId) : undefined;
    if (!boss || boss.dead) return;
    const bossDef = this.bossDef(session);
    boss.trialShield = false;
    session.shieldBrokenStage = Math.max(session.shieldBrokenStage, session.bossStage);
    // 每次击破壁垒，首领普攻更快更痛，技能间隔进入下一阶段。
    boss.attackIntervalMs = Math.max(1_000, Math.round(boss.attackIntervalMs * 0.86));
    boss.attackDamage = Math.round(boss.attackDamage * 1.08);
    session.nextSkillAt = now + 2_600;
    const finalBarrier = session.bossStage === 3 || bossDef.shieldThresholds.length === 1;
    this.setNotice(session, finalBarrier
      ? `${bossDef.name}最后的壁垒破碎！注意分摊与走位！`
      : `${bossDef.name}的壁垒破碎！进入下一阶段，攻击与技能更快。`, now, 4_500);
    session.publishAt = 0;
  }

  onMonsterKilled(m: Monster, now: number): void {
    if (m.trialId === undefined) return;
    const rogue = this.rogueSessions.get(m.trialId);
    if (rogue) { this.onRogueMonsterKilled(rogue, m, now); return; }
    const session = this.sessions.get(m.trialId);
    if (!session) return;
    if (session.bossId === m.id) {
      if (session.phase !== 'boss' && session.phase !== 'waves') return;
      if (session.bossIndex + 1 < DUNGEON_BOSSES.length) this.advanceBoss(session, m, now);
      else this.complete(session, m, now);
      return;
    }
    if (session.shieldAdds.has(m.id)) this.onShieldAddKilled(session, m.id, now);
    else session.publishAt = 0;
  }

  /** 前一位首领倒下：清掉它的召唤物，推进到下一处首领场地。 */
  private advanceBoss(session: DungeonSession, boss: Monster, now: number): void {
    const current = this.bossDef(session);
    if (boss.bossCast) {
      boss.bossCast = null;
      this.broadcastCast(session, boss.id, null);
    }
    const adds = [...session.shieldAdds];
    session.shieldAdds.clear();
    session.pendingSummon = null;
    boss.trialShield = false;
    const nextIndex = session.bossIndex + 1;
    const next = DUNGEON_BOSSES[nextIndex];
    if (!next) { this.complete(session, boss, now); return; }
    this.world.clearTrialMonsters(session.id, [boss.id, ...adds]);
    session.bossId = undefined;
    session.bossIndex = nextIndex;
    session.bossStage = 1;
    session.shieldBrokenStage = 0;
    session.skillStep = 0;
    session.nextSkillAt = 0;
    session.nextSpawnAt = now + DUNGEON.bossIntervalMs;
    const delay = Math.max(1, Math.round(DUNGEON.bossIntervalMs / 1000));
    const room = DUNGEON_ROOMS[next.room];
    this.setNotice(session, `${current.name}已倒下！${delay} 秒后${next.name}将在${room.name}现身。`, now, DUNGEON.bossIntervalMs + 1_000);
    session.publishAt = 0;
    this.publish(session, now);
  }

  // ---- 结算 ----

  private complete(session: DungeonSession, boss: Monster, now: number): void {
    if (session.phase === 'cleared' || session.phase === 'failed') return;
    const finalBoss = DUNGEON_BOSSES[DUNGEON_BOSSES.length - 1];
    session.phase = 'cleared';
    session.reason = undefined;
    session.outcomeAt = now + DUNGEON.bossVictoryDelayMs;
    session.notice = `${finalBoss.name}已被击败！拾取战利品，随后自动返回。`;
    session.noticeUntil = now + DUNGEON.bossVictoryDelayMs;
    if (boss.bossCast) {
      boss.bossCast = null;
      this.broadcastCast(session, boss.id, null);
    }
    const day = this.ensureDay();
    const elapsedMs = Math.max(1, now - session.startedAt);
    for (const member of session.members.values()) {
      const clears = day.clears.get(member.characterId) ?? 0;
      member.reward = dungeonRewardFor(session.difficulty, clears);
      day.clears.set(member.characterId, clears + 1);
    }
    const names = [...session.members.values()].map(m => m.name).join('、');
    const records = this.records[session.difficulty];
    records.push({ difficulty: session.difficulty, names, elapsedMs, at: this.world.wallNow });
    records.sort((a, b) => a.elapsedMs - b.elapsedMs);
    if (records.length > DUNGEON.recordSize) records.length = DUNGEON.recordSize;
    // 首领战利品已由 World.kill 的 dropLoot 掉在场地内；这里清掉仍活着的护卫并补发固定的地面战利品。
    const adds = [...session.shieldAdds];
    session.shieldAdds.clear();
    session.pendingSummon = null;
    boss.trialShield = false;
    this.world.clearTrialMonsters(session.id, [boss.id, ...adds]);
    const eligibleIds = [...session.members.keys()];
    const offsets = [{ x: -3.2, z: 0.6 }, { x: 3.2, z: -0.6 }, { x: 0.4, z: 3.4 }];
    DUNGEON_DIFFICULTY_DEFS[session.difficulty].groundDrops.forEach((drop, index) => {
      if (drop.count <= 0) return;
      const offset = offsets[index % offsets.length];
      this.world.spawnDrop(drop.item, drop.count, finalBoss.point.x + offset.x,
        finalBoss.point.z + offset.z, now, undefined, false, eligibleIds, undefined, 0, session.id);
    });
    session.publishAt = 0;
    this.publish(session, now);
  }

  fail(session: DungeonSession, now: number, reason: string): void {
    if (session.phase === 'failed' || session.phase === 'cleared') return;
    session.phase = 'failed';
    session.reason = reason;
    session.notice = reason;
    session.noticeUntil = now + DUNGEON.returnDelayMs;
    session.outcomeAt = now + DUNGEON.returnDelayMs;
    const boss = session.bossId !== undefined ? this.world.monstersById.get(session.bossId) : undefined;
    if (boss?.bossCast) {
      boss.bossCast = null;
      this.broadcastCast(session, boss.id, null);
    }
    if (boss) boss.trialShield = false;
    this.world.clearTrialEntities(session.id);
    session.publishAt = 0;
    this.publish(session, now);
  }

  private finalize(session: DungeonSession, now: number): void {
    if (!this.sessions.has(session.id)) return;
    const members = [...session.members.values()];
    const returned: Array<{ p: Player; point: Point; member: SessionMember }> = [];
    this.sessions.delete(session.id);
    this.world.clearTrialEntities(session.id);
    for (const member of members) {
      this.byCharacter.delete(member.characterId);
      const p = this.world.characters.get(member.characterId);
      if (!p) continue;
      if (p.trialId === session.id) this.world.trialReturn(p, session.id, member.returnPos.x, member.returnPos.z, now);
      returned.push({ p, point: member.returnPos, member });
    }
    for (const { p, point, member } of returned) {
      if (session.phase === 'cleared' && member.reward) {
        this.world.grantDungeonReward(p, member.reward, now);
      }
      if (p.disconnectedUntil === null) this.sendInfo(p, now, point);
    }
  }

  /** 所有成员都已离开：清场结束会话。 */
  private dismiss(session: DungeonSession): void {
    if (!this.sessions.has(session.id)) return;
    const now = this.world.now;
    const members = [...session.members.values()];
    this.sessions.delete(session.id);
    for (const member of members) {
      this.byCharacter.delete(member.characterId);
      const p = this.world.characters.get(member.characterId);
      if (p && p.trialId === session.id) this.world.trialReturn(p, session.id, member.returnPos.x, member.returnPos.z, now);
    }
    this.world.clearTrialEntities(session.id);
  }

  // ---- 成员生命周期与战利品 ----

  /** 玩家倒地：刷新面板与提示；单人复活或全员失败由下一 tick 的会话检查处理。 */
  onPlayerDown(p: Player, now: number): void {
    const rogue = this.rogueSessionOf(p.characterId);
    if (rogue) {
      if (rogue.phase === 'battle' || rogue.phase === 'boss' || rogue.phase === 'draft') {
        this.setRogueNotice(rogue, `${p.name} 倒下了，将在 ${Math.round(ROGUE.reviveDelayMs / 1000)} 秒后于当前戏台重燃。`, now, 3_500);
      }
      rogue.publishAt = 0;
      return;
    }
    const session = this.sessionOf(p.characterId);
    if (!session) return;
    if (session.phase === 'waves' || session.phase === 'boss') {
      this.setNotice(session, session.members.size === 1
        ? `${p.name} 倒下了，余烬正在重新燃起……`
        : `${p.name} 倒地，将在 ${Math.round(DUNGEON.reviveDelayMs / 1000)} 秒后于入口复活。`, now, 3_500);
    }
    session.publishAt = 0;
  }

  /** 玩家倒地等待时间到点时，由 World 的主循环调用；返回 true 表示副本已接管复活。 */
  reviveFromTick(p: Player, now: number): boolean {
    const rogue = this.rogueSessionOf(p.characterId);
    if (rogue) {
      if (rogue.phase === 'cleared' || rogue.phase === 'failed') return true;
      const member = rogue.members.get(p.characterId);
      if (!member) return true;
      const point = this.rogueSlot(rogue, p.characterId);
      const fraction = rogue.members.size === 1 ? 0.55 : 0.5;
      this.world.trialRevive(p, rogue.id, point.x, point.z, now, fraction);
      this.applyRogueBoons(rogue, p);
      rogue.wipePending = false;
      this.setRogueNotice(rogue, `${p.name} 在戏台边重新站稳，重新加入战斗！`, now, 3_000);
      rogue.publishAt = 0;
      this.publishRogue(rogue, now);
      return true;
    }
    const session = this.sessionOf(p.characterId);
    if (!session) return false;
    if (session.phase !== 'waves' && session.phase !== 'boss') return true;
    const member = session.members.get(p.characterId);
    if (!member) return true;
    const index = [...session.members.keys()].indexOf(p.characterId);
    const slot = ENTRY_SLOTS[Math.max(0, index) % ENTRY_SLOTS.length];
    const x = DUNGEON_ARENA.entry.x + slot.x, z = DUNGEON_ARENA.entry.z + slot.z;
    const fraction = session.members.size === 1 ? 0.55 : 0.5;
    this.world.trialRevive(p, session.id, x, z, now, fraction);
    this.setNotice(session, `${p.name} 在入口处重新站稳，重新加入战斗！`, now, 3_000);
    session.publishAt = 0;
    this.publish(session, now);
    return true;
  }

  /** 重连或顶号后恢复副本会话信息；会话已被移除时清掉孤立标记。 */
  restorePlayer(p: Player, now: number): void {
    const rogue = p.trialId !== undefined ? this.rogueSessions.get(p.trialId) : undefined;
    if (rogue) {
      const member = rogue.members.get(p.characterId);
      if (!member) { p.trialId = undefined; delete p.rogueBoon; return; }
      this.rogueByCharacter.set(p.characterId, rogue.id);
      this.applyRogueBoons(rogue, p);
      this.sendRogueInfo(p, now);
      return;
    }
    const session = p.trialId !== undefined ? this.sessions.get(p.trialId) : undefined;
    if (!session) {
      if (p.trialId !== undefined) p.trialId = undefined;
      delete p.rogueBoon;
      return;
    }
    const member = session.members.get(p.characterId);
    if (!member) { p.trialId = undefined; return; }
    this.byCharacter.set(p.characterId, session.id);
    this.sendInfo(p, now);
  }

  /** 副本掉落资格：所有仍在本场副本内的角色都有资格，最大贡献者优先生效但 10 秒后公开。 */
  lootEligible(trialId: number, killer?: Player):
    { eligibleIds: number[]; contributors: TrialContribution[]; leadCharacterId?: number } | undefined {
    const session = this.sessions.get(trialId);
    if (!session) return undefined;
    const eligibleIds = [...session.members.keys()];
    const contributors: TrialContribution[] = eligibleIds.map(characterId => ({ characterId, damage: 1, score: 1 }));
    const leadCharacterId = killer && session.members.has(killer.characterId) ? killer.characterId : eligibleIds[0];
    return { eligibleIds, contributors, ...(leadCharacterId !== undefined ? { leadCharacterId } : {}) };
  }

  // ---- 百相戏台：1–4 人随机演练副本 ----

  syncRogue(playerId: number, now = this.world.now): void {
    const p = this.world.players.get(playerId);
    if (!p) return;
    this.sendRogueInfo(p, now);
  }

  enterRogue(playerId: number, now: number): void {
    const p = this.world.players.get(playerId);
    if (!p) return;
    const reject = (reason: RogueErrorReason) => {
      p.conn.send({ t: 'rogueError', reason });
      this.sendRogueInfo(p, now);
    };
    const group = this.entryGroup(p);
    const problem = this.rogueEntryProblem(p, group, now);
    if (problem) { reject(problem); return; }
    const id = this.nextSessionId++;
    const plan = this.rollRoguePlan();
    const firstArena = ROGUE_ARENAS[plan[0].arena];
    const session: RogueSession = {
      id, phase: 'battle', startedAt: now, endsAt: now + ROGUE.timeLimitMs,
      members: new Map(), plan, stageIndex: 0, arenaIndex: plan[0].arena,
      bossIndex: Math.floor(Math.random() * DUNGEON_BOSSES.length), boons: emptyRogueBoons(), lives: 1,
      draftChoices: [], stageIds: new Set(), bossId: undefined, bossShieldBroken: false,
      pendingSummon: false, shieldAdds: new Set(), skillStep: 0, nextSkillAt: 0,
      nextSpawnAt: now + ROGUE.firstStageDelayMs, wipePending: false, publishAt: 0,
      notice: `${ROGUE.name}开场：连演 ${ROGUE.battleStages} 幕随机戏台，终幕迎战随机首领残影。`,
      noticeUntil: now + 4_500,
    };
    const placed: Array<{ p: Player; x: number; z: number }> = [];
    group.forEach((member, index) => {
      const slot = ROGUE.entrySlots[index % ROGUE.entrySlots.length];
      const dest = { x: firstArena.center.x + slot.x, z: firstArena.center.z + slot.z };
      session.members.set(member.characterId, {
        characterId: member.characterId, name: member.name, classId: member.classId,
        level: member.level, returnPos: { x: member.x, z: member.z },
      });
      this.rogueByCharacter.set(member.characterId, id);
      this.world.trialEnter(member, id, dest.x, dest.z, now);
      this.applyRogueBoons(session, member);
      placed.push({ p: member, x: dest.x, z: dest.z });
    });
    this.rogueSessions.set(id, session);
    this.publishRogue(session, now);
    for (const { p: member, x, z } of placed) this.sendRogueInfo(member, now, { x, z });
  }

  leaveRogue(playerId: number, now: number): void {
    const p = this.world.players.get(playerId);
    if (!p) return;
    const session = this.rogueSessionOf(p.characterId);
    if (!session) { p.conn.send({ t: 'rogueError', reason: 'notInTrial' }); return; }
    this.exitRogueMember(session, p, now, '离开');
  }

  chooseRogue(playerId: number, choice: RogueBoonId, now: number): void {
    const p = this.world.players.get(playerId);
    if (!p) return;
    const session = this.rogueSessionOf(p.characterId);
    const reject = (reason: RogueErrorReason) => {
      p.conn.send({ t: 'rogueError', reason });
      this.sendRogueInfo(p, now);
    };
    if (!session) { reject('notInTrial'); return; }
    if (session.phase !== 'draft' || !session.draftChoices.includes(choice)) { reject('invalidChoice'); return; }
    this.applyRogueChoice(session, choice, now);
    this.publishRogue(session, now);
  }

  setRogueCosmetic(playerId: number, slot: CosmeticSlot, id: string | null): void {
    const p = this.world.players.get(playerId);
    if (!p) return;
    const ok = this.world.setCosmetic(playerId, slot, id);
    if (ok) this.sendRogueInfo(p, this.world.now);
    else this.sendRogueInfo(p, this.world.now);
  }

  private rollRoguePlan(): RogueStagePlan[] {
    const arenas = ROGUE_ARENAS.map((_, index) => index);
    for (let i = arenas.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arenas[i], arenas[j]] = [arenas[j], arenas[i]];
    }
    const plan: RogueStagePlan[] = [];
    let lastEncounter = '';
    for (let i = 0; i < ROGUE.battleStages; i++) {
      let encounter = ROGUE_ENCOUNTERS[Math.floor(Math.random() * ROGUE_ENCOUNTERS.length)];
      if (ROGUE_ENCOUNTERS.length > 1) {
        let guard = 0;
        while (encounter.id === lastEncounter && guard++ < 4) {
          encounter = ROGUE_ENCOUNTERS[Math.floor(Math.random() * ROGUE_ENCOUNTERS.length)];
        }
      }
      lastEncounter = encounter.id;
      plan.push({ arena: arenas[i % arenas.length], encounterId: encounter.id });
    }
    return plan;
  }

  private rogueEntryProblem(p: Player, group: Player[], now: number): RogueErrorReason | null {
    if (p.trialId !== undefined) return 'inTrial';
    if (p.dead) return 'dead';
    if (this.world.dungeonBusy(p, now)) return 'busy';
    const party = this.world.parties.partyOf(p.characterId);
    if (party && party.leaderId !== p.characterId) return 'notLeader';
    if (party && party.members.some(m => m.offlineAt !== null || !this.world.characters.has(m.characterId))) return 'partyMemberIneligible';
    if (group.length > ROGUE.partySize) return 'partyTooLarge';
    if (party && group.length !== party.members.length) return 'partyMemberIneligible';
    if (!party && group.length !== 1) return 'partyTooLarge';
    const entry = DUNGEON_ARENA.entry;
    if (Math.hypot(p.x - entry.x, p.z - entry.z) > ENTRY_RADIUS) return 'busy';
    if (p.level < ROGUE.minLevel) return 'levelTooLow';
    for (const member of group) {
      if (member === p) continue;
      if (member.dead || member.trialId !== undefined || this.world.dungeonBusy(member, now)) return 'partyMemberIneligible';
      if (Math.hypot(member.x - entry.x, member.z - entry.z) > ENTRY_RADIUS) return 'partyMemberIneligible';
      if (member.level < ROGUE.minLevel) return 'partyMemberIneligible';
    }
    return null;
  }

  private exitRogueMember(session: RogueSession, p: Player, now: number, verb: string): void {
    const member = session.members.get(p.characterId);
    if (!member) return;
    session.members.delete(p.characterId);
    this.rogueByCharacter.delete(p.characterId);
    if (p.trialId === session.id) this.world.trialReturn(p, session.id, member.returnPos.x, member.returnPos.z, now);
    if (p.disconnectedUntil === null) this.sendRogueInfo(p, now, member.returnPos);
    if (!session.members.size) { this.dismissRogue(session); return; }
    if (session.phase === 'battle' || session.phase === 'boss' || session.phase === 'draft') {
      this.setRogueNotice(session, `${member.name} ${verb}了戏台，队伍仍在继续。`, now, 3_500);
      this.publishRogue(session, now);
    }
  }

  private dismissRogue(session: RogueSession): void {
    if (!this.rogueSessions.has(session.id)) return;
    const now = this.world.now;
    const members = [...session.members.values()];
    this.rogueSessions.delete(session.id);
    for (const member of members) {
      this.rogueByCharacter.delete(member.characterId);
      const p = this.world.characters.get(member.characterId);
      if (p && p.trialId === session.id) this.world.trialReturn(p, session.id, member.returnPos.x, member.returnPos.z, now);
    }
    this.world.clearTrialEntities(session.id);
  }

  private onlineRogueMembers(session: RogueSession): Player[] {
    const out: Player[] = [];
    for (const member of session.members.values()) {
      const p = this.world.characters.get(member.characterId);
      if (p && p.disconnectedUntil === null) out.push(p);
    }
    return out;
  }

  private applyRogueBoons(session: RogueSession, p: Player): void {
    p.rogueBoon = {
      damage: rogueBoonDamageMultiplier(session.boons),
      taken: rogueBoonDamageTakenMultiplier(session.boons),
    };
  }

  private averageRogueLevel(session: RogueSession): number {
    let total = 0, count = 0;
    for (const member of session.members.values()) { total += member.level; count++; }
    return count ? total / count : ROGUE.minLevel;
  }

  private rogueArenaCenter(session: RogueSession): Point {
    return session.stageIndex >= ROGUE.battleStages
      ? ROGUE_FINAL_ROOM.center
      : ROGUE_ARENAS[session.arenaIndex].center;
  }

  private rogueSlot(session: RogueSession, characterId: number): Point {
    const index = [...session.members.keys()].indexOf(characterId);
    const slot = ROGUE.entrySlots[Math.max(0, index) % ROGUE.entrySlots.length];
    const center = this.rogueArenaCenter(session);
    return { x: center.x + slot.x, z: center.z + slot.z };
  }

  private warpRogueParty(session: RogueSession, center: Point, now: number): void {
    const moves: Array<{ p: Player; x: number; z: number }> = [];
    const keys = [...session.members.keys()];
    for (const characterId of keys) {
      const p = this.world.characters.get(characterId);
      if (!p || p.disconnectedUntil !== null || p.dead) continue;
      const index = keys.indexOf(characterId);
      const slot = ROGUE.entrySlots[Math.max(0, index) % ROGUE.entrySlots.length];
      const x = center.x + slot.x, z = center.z + slot.z;
      this.world.trialWarp(p, session.id, x, z, now);
      moves.push({ p, x, z });
    }
    for (const { p, x, z } of moves) this.sendRogueInfo(p, now, { x, z });
  }

  private tickRogue(session: RogueSession, now: number): void {
    if (session.notice && (session.noticeUntil ?? 0) <= now) {
      session.notice = undefined; session.noticeUntil = undefined;
    }
    if (session.phase === 'cleared' || session.phase === 'failed') {
      if (now >= (session.outcomeAt ?? now)) this.finalizeRogue(session, now);
      else if (now >= session.publishAt) this.publishRogue(session, now);
      return;
    }
    if (now >= session.endsAt) {
      const minutes = Math.round(ROGUE.timeLimitMs / 60_000);
      this.failRogue(session, now, `时间已到：未能在 ${minutes} 分钟内通关百相戏台。`);
      return;
    }
    const online = this.onlineRogueMembers(session);
    if (!online.length) { this.dismissRogue(session); return; }
    const alive = online.filter(p => !p.dead);
    if (!alive.length) {
      if (!session.wipePending) {
        if (session.lives > 0) {
          session.lives--;
          session.wipePending = true;
          this.setRogueNotice(session, `全员倒地，余烬护符生效：${Math.round(ROGUE.reviveDelayMs / 1000)} 秒后全队重燃（剩余 ${session.lives} 次）。`, now, 4_000);
        } else {
          this.failRogue(session, now, '全员倒地，余烬已用完，戏台试演结束。');
          return;
        }
      }
    } else if (session.wipePending) session.wipePending = false;

    if (session.phase === 'battle') {
      if (!session.stageIds.size && now >= session.nextSpawnAt) this.spawnRogueStage(session, now);
    } else if (session.phase === 'draft') {
      if (session.draftDeadline !== undefined && now >= session.draftDeadline && session.draftChoices.length) {
        const pick = session.draftChoices[Math.floor(Math.random() * session.draftChoices.length)] ?? session.draftChoices[0];
        this.applyRogueChoice(session, pick, now);
      }
    } else if (session.phase === 'boss') {
      this.tickRogueBoss(session, now);
    }
    if (now >= session.publishAt) this.publishRogue(session, now);
  }

  private spawnRogueStage(session: RogueSession, now: number): void {
    if (session.stageIndex >= ROGUE.battleStages) { this.spawnRogueBoss(session, now); return; }
    const plan = session.plan[session.stageIndex];
    const arena = ROGUE_ARENAS[plan.arena];
    session.arenaIndex = plan.arena;
    if (session.stageIndex > 0) this.warpRogueParty(session, arena.center, now);
    if (session.boons.spring > 0) {
      for (const p of this.onlineRogueMembers(session)) if (!p.dead) this.world.trialHeal(p, 0.08 * session.boons.spring, now);
    }
    const encounter = rogueEncounterDef(plan.encounterId);
    const partyHp = roguePartyHpScale(session.members.size);
    const partyDamage = roguePartyDamageScale(session.members.size);
    const baseLevel = Math.max(ROGUE.minLevel, Math.min(30, Math.round(this.averageRogueLevel(session))));
    session.stageIds.clear();
    for (const spec of encounter.monsters) {
      const level = Math.max(12, Math.min(30, baseLevel + (spec.levelOffset ?? 0)));
      const id = this.world.spawnMonster(arena.center.x + spec.dx, arena.center.z + spec.dz,
        spec.kind, level, null, !!spec.elite, false, {
          trialId: session.id, customName: spec.name,
          hpMultiplier: (spec.hpMultiplier ?? 1) * partyHp,
          damageMultiplier: (spec.damageMultiplier ?? 1) * partyDamage,
          aggroRadius: 20,
        });
      session.stageIds.add(id);
    }
    this.setRogueNotice(session, `${this.rogueStageTitle(session)}：${encounter.hint}`, now, 4_500);
    session.publishAt = 0;
  }

  private asyncRogueStageTitle(session: RogueSession): string {
    if (session.stageIndex >= ROGUE.battleStages) return `终幕 · ${rogueBossDef(session.bossIndex).name}`;
    const plan = session.plan[session.stageIndex];
    if (!plan) return `第 ${session.stageIndex + 1} 幕`;
    return `第 ${session.stageIndex + 1} 幕 · ${rogueEncounterDef(plan.encounterId).name}`;
  }

  private rogueStageTitle(session: RogueSession): string {
    return this.asyncRogueStageTitle(session);
  }

  private beginRogueDraft(session: RogueSession, now: number): void {
    session.phase = 'draft';
    session.draftChoices = rollRogueChoices(session.boons);
    session.draftDeadline = now + ROGUE.draftTimeoutMs;
    this.setRogueNotice(session, `${this.rogueStageTitle(session)}清场！三选一戏签，全队共享，每位成员可点选。`, now, 4_000);
    session.publishAt = 0;
  }

  private applyRogueChoice(session: RogueSession, choice: RogueBoonId, now: number): void {
    if (!session.draftChoices.includes(choice)) return;
    session.boons[choice] = (session.boons[choice] ?? 0) + 1;
    if (choice === 'ember') session.lives = Math.min(3, session.lives + 1);
    for (const member of session.members.values()) {
      const p = this.world.characters.get(member.characterId);
      if (p) this.applyRogueBoons(session, p);
    }
    if (choice === 'spring') {
      for (const p of this.onlineRogueMembers(session)) if (!p.dead) this.world.trialHeal(p, 0.4, now);
    }
    const def = rogueBoonDef(choice);
    session.draftChoices = [];
    session.draftDeadline = undefined;
    session.stageIndex++;
    session.stageIds.clear();
    session.nextSkillAt = 0;
    session.pendingSummon = false;
    session.shieldAdds.clear();
    session.bossId = undefined;
    session.bossShieldBroken = false;
    session.nextSpawnAt = now + ROGUE.nextStageDelayMs;
    if (session.stageIndex >= ROGUE.battleStages) {
      session.phase = 'boss';
      const boss = rogueBossDef(session.bossIndex);
      this.setRogueNotice(session, `戏签「${def.name}」生效！${boss.name}即将在未归之门现身。`, now, ROGUE.nextStageDelayMs + 1_000);
    } else {
      session.phase = 'battle';
      session.arenaIndex = session.plan[session.stageIndex].arena;
      const encounter = rogueEncounterDef(session.plan[session.stageIndex].encounterId);
      this.setRogueNotice(session, `戏签「${def.name}」生效！下一幕：${encounter.name}。`, now, ROGUE.nextStageDelayMs + 1_000);
    }
    session.publishAt = 0;
  }

  private onRogueMonsterKilled(session: RogueSession, m: Monster, now: number): void {
    if (session.phase === 'cleared' || session.phase === 'failed') return;
    if (session.bossId === m.id) {
      if (session.phase === 'boss') this.completeRogue(session, m, now);
      return;
    }
    if (session.shieldAdds.has(m.id)) { this.onRogueShieldAddKilled(session, m.id, now); return; }
    if (session.stageIds.delete(m.id) && !session.stageIds.size && session.phase === 'battle') {
      this.beginRogueDraft(session, now);
    }
    session.publishAt = 0;
  }

  private spawnRogueBoss(session: RogueSession, now: number): void {
    if (session.stageIndex < ROGUE.battleStages) session.stageIndex = ROGUE.battleStages;
    const center = ROGUE_FINAL_ROOM.center;
    this.warpRogueParty(session, center, now);
    if (session.boons.spring > 0) {
      for (const p of this.onlineRogueMembers(session)) if (!p.dead) this.world.trialHeal(p, 0.08 * session.boons.spring, now);
    }
    const bossDef = rogueBossDef(session.bossIndex);
    const scale = roguePartyHpScale(session.members.size);
    const avg = this.averageRogueLevel(session);
    const level = Math.max(ROGUE.minLevel + 2, Math.min(30, Math.round(avg + 1)));
    const id = this.world.spawnMonster(center.x, center.z, bossDef.kind, level, null, true, false, {
      trialId: session.id, customName: bossDef.name,
      bossHp: Math.max(1, Math.round(ROGUE.bossHp * (0.85 + 0.075 * session.bossIndex) * scale)),
      damageMultiplier: (ROGUE.bossDamageFactor * bossDef.damageFactor / 1.2) * roguePartyDamageScale(session.members.size),
      aggroRadius: bossDef.aggroRadius,
      attackIntervalMs: 1_800,
    });
    const boss = this.world.monstersById.get(id);
    if (boss) boss.trialShield = false;
    session.phase = 'boss';
    session.arenaIndex = 8;
    session.bossId = id;
    session.stageIds.clear();
    session.bossShieldBroken = false;
    session.pendingSummon = false;
    session.shieldAdds.clear();
    session.skillStep = 0;
    session.nextSkillAt = now + 3_500;
    this.setRogueNotice(session, `终幕 · ${bossDef.name}现身：分散站位，准备迎战！`, now, 4_500);
    session.publishAt = 0;
  }

  private tickRogueBoss(session: RogueSession, now: number): void {
    if (session.bossId === undefined) {
      if (now >= session.nextSpawnAt) this.spawnRogueBoss(session, now);
      return;
    }
    const boss = this.world.monstersById.get(session.bossId);
    if (!boss || !boss.inWorld || boss.dead) return;
    const ratio = boss.hp / boss.maxHp;
    if (!session.bossShieldBroken && !session.pendingSummon && !boss.bossCast && ratio <= ROGUE.bossShieldThreshold) {
      this.beginRogueSummon(session, boss, now);
    }
    if (boss.bossCast && now >= boss.bossCast.resolvesAt) {
      const cast = boss.bossCast;
      boss.bossCast = null;
      this.broadcastRogueCast(session, boss.id, null);
      this.resolveRogueBossCast(session, boss, cast, now);
    }
    if (!boss.inWorld || boss.dead) return;
    if (boss.bossCast || boss.trialShield || session.pendingSummon || boss.ai !== 'chase') return;
    if (now >= session.nextSkillAt) this.castRogueBossSkill(session, boss, now);
  }

  private beginRogueSummon(session: RogueSession, boss: Monster, now: number): void {
    if (boss.bossCast || boss.trialShield) return;
    session.pendingSummon = true;
    const bossDef = rogueBossDef(session.bossIndex);
    const skill = bossDef.skills.summon;
    const cast: BossCast = {
      skill: 'summon', x: boss.x, z: boss.z, yaw: 0, resolvesAt: now + skill.warningMs,
      radius: skill.radius, warningMs: skill.warningMs,
    };
    boss.bossCast = cast;
    boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
    session.nextSkillAt = cast.resolvesAt + 2_500;
    this.broadcastRogueCast(session, boss.id, cast);
    this.setRogueNotice(session, `${bossDef.skills.summon.name}升起：先击败召唤出的护卫，才能继续伤到${bossDef.name}！`, now, 3_000);
    session.publishAt = 0;
  }

  private castRogueBossSkill(session: RogueSession, boss: Monster, now: number): void {
    const bossDef = rogueBossDef(session.bossIndex);
    const sequence = bossDef.skillSequence;
    const skill = sequence[session.skillStep % sequence.length];
    session.skillStep++;
    if (skill === 'slam') {
      const s = bossDef.skills.slam;
      const cast: BossCast = {
        skill: 'slam', x: boss.x, z: boss.z, yaw: 0, resolvesAt: now + s.warningMs,
        radius: s.radius, warningMs: s.warningMs,
      };
      boss.bossCast = cast;
      boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
      this.broadcastRogueCast(session, boss.id, cast);
      this.setRogueNotice(session, dungeonBossSkillText('slam', undefined, bossDef.name), now, s.warningMs);
    } else if (skill === 'breath') {
      const s = bossDef.skills.breath;
      const target = this.rogueBossTarget(session, boss);
      const yaw = target ? Math.atan2(target.x - boss.x, target.z - boss.z) : 0;
      const cast: BossCast = {
        skill: 'breath', x: boss.x, z: boss.z, yaw, resolvesAt: now + s.warningMs,
        range: s.range, halfAngle: s.halfAngle, warningMs: s.warningMs,
      };
      boss.bossCast = cast;
      boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
      this.broadcastRogueCast(session, boss.id, cast);
      this.setRogueNotice(session, dungeonBossSkillText('breath', undefined, bossDef.name), now, s.warningMs);
    } else {
      const s = bossDef.skills.chains;
      const target = this.rogueChainsTarget(session, boss);
      if (!target) { session.nextSkillAt = now + 1_500; return; }
      const cast: BossCast = {
        skill: 'chains', x: target.x, z: target.z, yaw: 0, resolvesAt: now + s.warningMs,
        radius: s.radius, warningMs: s.warningMs, targetId: target.id,
      };
      boss.bossCast = cast;
      boss.nextAttackAt = Math.max(boss.nextAttackAt, cast.resolvesAt);
      this.broadcastRogueCast(session, boss.id, cast);
      this.setRogueNotice(session, dungeonBossSkillText('chains', target.name, bossDef.name), now, s.warningMs);
    }
    const interval = ROGUE.bossSkillIntervalMs * bossDef.skillIntervalFactor * (session.bossShieldBroken ? 0.86 : 1);
    session.nextSkillAt = now + Math.round(interval);
    session.publishAt = 0;
  }

  private rogueBossTarget(session: RogueSession, boss: Monster): Player | undefined {
    const direct = boss.targetId ? this.world.players.get(boss.targetId) : undefined;
    if (direct && direct.trialId === session.id && !direct.dead) return direct;
    const alive = this.onlineRogueMembers(session).filter(p => !p.dead);
    return alive.length ? alive[0] : undefined;
  }

  private rogueChainsTarget(session: RogueSession, boss: Monster): Player | undefined {
    const alive = this.onlineRogueMembers(session).filter(p => !p.dead);
    if (!alive.length) return undefined;
    if (alive.length === 1) return alive[0];
    const nonTank = alive.filter(p => p.id !== boss.targetId);
    const pool = nonTank.length ? nonTank : alive;
    return pool[session.skillStep % pool.length] ?? pool[0];
  }

  private resolveRogueBossCast(session: RogueSession, boss: Monster, cast: BossCast, now: number): void {
    const bossDef = rogueBossDef(session.bossIndex);
    if (cast.skill === 'summon') {
      session.pendingSummon = false;
      const center = ROGUE_FINAL_ROOM.center;
      const partyHp = roguePartyHpScale(session.members.size);
      const partyDamage = roguePartyDamageScale(session.members.size);
      const avg = this.averageRogueLevel(session);
      session.shieldAdds.clear();
      for (const add of bossDef.phase2Adds) {
        const elite = 'elite' in add && add.elite === true;
        const level = Math.max(ROGUE.minLevel, Math.min(30, Math.round(avg + (add.level - bossDef.level))));
        const x = center.x + (add.point.x - bossDef.point.x);
        const z = center.z + (add.point.z - bossDef.point.z);
        const id = this.world.spawnMonster(x, z, add.kind, level, null, elite, false, {
          trialId: session.id, customName: add.name,
          hpMultiplier: (add.hpMultiplier ?? 1) * partyHp,
          damageMultiplier: (add.damageMultiplier ?? 1) * partyDamage,
          aggroRadius: 30,
        });
        session.shieldAdds.add(id);
      }
      boss.trialShield = true;
      this.setRogueNotice(session, `${bossDef.skills.summon.name}升起：先击败全部召唤护卫，才能继续伤到${bossDef.name}！`, now, 4_500);
      session.nextSkillAt = now + 3_000;
      session.publishAt = 0;
      return;
    }
    if (cast.skill === 'slam') {
      const s = bossDef.skills.slam;
      const radius = cast.radius ?? s.radius ?? 5;
      for (const p of this.onlineRogueMembers(session)) {
        if (p.dead) continue;
        if (Math.hypot(p.x - cast.x, p.z - cast.z) > radius) continue;
        this.world.trialSkillDamage(boss, p, Math.round(boss.attackDamage * s.multiplier), now, { kind: 'ground' });
      }
      return;
    }
    if (cast.skill === 'breath') {
      const s = bossDef.skills.breath;
      const range = cast.range ?? s.range ?? 11;
      const halfAngle = cast.halfAngle ?? s.halfAngle ?? Math.PI / 5;
      const fx = Math.sin(cast.yaw), fz = Math.cos(cast.yaw);
      for (const p of this.onlineRogueMembers(session)) {
        if (p.dead) continue;
        const dx = p.x - cast.x, dz = p.z - cast.z;
        const dist = Math.hypot(dx, dz);
        if (dist > range || dist < 0.01) continue;
        const dot = (dx * fx + dz * fz) / dist;
        const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
        if (angle > halfAngle + Math.atan2(0.45, Math.max(1, dist)) + 0.04) continue;
        this.world.trialSkillDamage(boss, p, Math.round(boss.attackDamage * s.multiplier), now, { kind: 'breath' });
      }
      return;
    }
    if (cast.skill === 'chains') {
      const s = bossDef.skills.chains;
      const radius = cast.radius ?? s.radius ?? 4;
      const inside = this.onlineRogueMembers(session).filter(p =>
        !p.dead && Math.hypot(p.x - cast.x, p.z - cast.z) <= radius);
      if (!inside.length) {
        this.setRogueNotice(session, '锁魂链落空：没有人留在锁定区域内。', now, 2_500);
        return;
      }
      const base = boss.attackDamage;
      if (inside.length === 1) {
        const solo = inside[0];
        const dealt = this.world.trialSkillDamage(boss, solo, Math.round(base * s.soloMultiplier), now, { kind: 'ground', stunMs: s.stunMs });
        this.setRogueNotice(session, dealt > 0
          ? `锁魂链只锁住了 ${solo.name}：独自承受重创并被眩晕！`
          : `${solo.name} 闪开了锁魂链。`, now, 3_000);
      } else {
        const total = base * s.shareTotalMultiplier;
        const per = Math.max(base * s.minPerTarget, total / inside.length);
        for (const member of inside) this.world.trialSkillDamage(boss, member, Math.round(per), now, { kind: 'ground' });
        this.setRogueNotice(session, `锁魂链由 ${inside.length} 人共同分摊：每人承受 ${Math.round(per)} 点伤害。`, now, 3_000);
      }
    }
  }

  private onRogueShieldAddKilled(session: RogueSession, addId: number, now: number): void {
    if (!session.shieldAdds.delete(addId)) return;
    if (session.shieldAdds.size > 0) { session.publishAt = 0; return; }
    const boss = session.bossId !== undefined ? this.world.monstersById.get(session.bossId) : undefined;
    if (!boss || boss.dead) return;
    const bossDef = rogueBossDef(session.bossIndex);
    boss.trialShield = false;
    session.bossShieldBroken = true;
    boss.attackIntervalMs = Math.max(1_000, Math.round(boss.attackIntervalMs * 0.86));
    boss.attackDamage = Math.round(boss.attackDamage * 1.08);
    session.nextSkillAt = now + 2_600;
    this.setRogueNotice(session, `${bossDef.name}的壁垒破碎！注意走位与分摊，继续输出！`, now, 4_500);
    session.publishAt = 0;
  }

  private completeRogue(session: RogueSession, boss: Monster, now: number): void {
    if (session.phase === 'cleared' || session.phase === 'failed') return;
    session.phase = 'cleared';
    session.reason = undefined;
    session.outcomeAt = now + ROGUE.victoryDelayMs;
    if (boss.bossCast) {
      boss.bossCast = null;
      this.broadcastRogueCast(session, boss.id, null);
    }
    boss.trialShield = false;
    const adds = [...session.shieldAdds];
    session.shieldAdds.clear();
    session.pendingSummon = false;
    this.world.clearTrialMonsters(session.id, [boss.id, ...adds]);
    const bossDef = rogueBossDef(session.bossIndex);
    const owned = [...session.members.keys()].map(characterId =>
      this.world.characters.get(characterId)?.appearance?.cosmeticUnlocks ?? []);
    const reward = pickRogueReward(COSMETICS, owned);
    if (reward) {
      for (const member of session.members.values()) {
        const p = this.world.characters.get(member.characterId);
        if (p) this.world.unlockCosmetic(p, reward.id);
      }
      session.reward = { cosmeticId: reward.id, name: reward.name, desc: reward.desc };
      session.notice = `${bossDef.name}的残影散去了！全队解锁无属性幻化「${reward.name}」，可在戏台面板装备。`;
    } else {
      session.reward = { allOwned: true };
      session.notice = `${bossDef.name}的残影散去了！戏台全部幻化均已解锁。`;
    }
    session.noticeUntil = now + ROGUE.victoryDelayMs;
    const names = [...session.members.values()].map(m => m.name).join('、');
    this.rogueRecords.push({ names, elapsedMs: Math.max(1, now - session.startedAt), at: this.world.wallNow });
    this.rogueRecords.sort((a, b) => a.elapsedMs - b.elapsedMs);
    if (this.rogueRecords.length > ROGUE.recordSize) this.rogueRecords.length = ROGUE.recordSize;
    session.publishAt = 0;
    this.publishRogue(session, now);
  }

  private failRogue(session: RogueSession, now: number, reason: string): void {
    if (session.phase === 'failed' || session.phase === 'cleared') return;
    session.phase = 'failed';
    session.reason = reason;
    session.notice = reason;
    session.noticeUntil = now + ROGUE.returnDelayMs;
    session.outcomeAt = now + ROGUE.returnDelayMs;
    const boss = session.bossId !== undefined ? this.world.monstersById.get(session.bossId) : undefined;
    if (boss?.bossCast) {
      boss.bossCast = null;
      this.broadcastRogueCast(session, boss.id, null);
    }
    if (boss) boss.trialShield = false;
    this.world.clearTrialEntities(session.id);
    session.publishAt = 0;
    this.publishRogue(session, now);
  }

  private finalizeRogue(session: RogueSession, now: number): void {
    if (!this.rogueSessions.has(session.id)) return;
    const members = [...session.members.values()];
    this.rogueSessions.delete(session.id);
    this.world.clearTrialEntities(session.id);
    for (const member of members) {
      this.rogueByCharacter.delete(member.characterId);
      const p = this.world.characters.get(member.characterId);
      if (!p) continue;
      if (p.trialId === session.id) this.world.trialReturn(p, session.id, member.returnPos.x, member.returnPos.z, now);
      if (p.disconnectedUntil === null) this.sendRogueInfo(p, now, member.returnPos);
    }
  }

  private sendRogueInfo(p: Player, now: number, teleport?: Point): void {
    p.conn.send({ t: 'rogueState', info: this.rogueInfoFor(p, now, teleport) });
  }

  private rogueInfoFor(p: Player, now: number, teleport?: Point): RogueInfo {
    const party = this.world.parties.partyOf(p.characterId);
    const group = this.entryGroup(p);
    const problem = this.rogueEntryProblem(p, group, now);
    const session = this.rogueSessionOf(p.characterId);
    const owned = p.appearance?.cosmeticUnlocks ?? [];
    return {
      partySize: group.length,
      inParty: !!party,
      leader: !party || party.leaderId === p.characterId,
      option: problem ? { ok: false, problem } : { ok: true },
      ...(session ? { session: this.rogueSessionView(session, p, now) } : {}),
      records: this.rogueRecords.slice(0, 6),
      cosmetics: {
        unlocked: [...owned],
        ...(p.appearance?.cosmeticWeapon ? { weapon: p.appearance.cosmeticWeapon } : {}),
        ...(p.appearance?.cosmeticBody ? { body: p.appearance.cosmeticBody } : {}),
      },
      ...(teleport ? { teleport: { x: teleport.x, z: teleport.z } } : {}),
    };
  }

  private rogueSessionView(session: RogueSession, p: Player, now: number): RogueSessionView {
    const party = this.world.parties.partyOf(p.characterId);
    const members: DungeonMemberView[] = [];
    for (const member of session.members.values()) {
      const mp = this.world.characters.get(member.characterId);
      members.push({
        name: member.name, level: member.level, classId: member.classId,
        dead: !mp || mp.dead, online: !!mp && mp.disconnectedUntil === null,
        ...(party?.leaderId === member.characterId ? { leader: true } : {}),
      });
    }
    const bossDef = rogueBossDef(session.bossIndex);
    const boss = session.bossId !== undefined ? this.world.monstersById.get(session.bossId) : undefined;
    let stageTitle = '';
    let stageHint = '';
    if (session.phase === 'battle') {
      stageTitle = this.rogueStageTitle(session);
      const plan = session.plan[session.stageIndex];
      stageHint = plan ? rogueEncounterDef(plan.encounterId).hint : '';
    } else if (session.phase === 'draft') {
      stageTitle = `第 ${session.stageIndex + 1} 幕清场 · 三选一戏签`;
      stageHint = '全队共享所选戏签，每位成员可点选；超时会自动选择一枚。';
    } else if (session.phase === 'boss') {
      stageTitle = `终幕 · ${bossDef.name}`;
      stageHint = boss
        ? (boss.trialShield
          ? '首领的壁垒尚未击破：先消灭全部护卫，才能继续对它造成伤害。'
          : `分散躲避${bossDef.skills.slam.name}与${bossDef.skills.breath.name}；被${bossDef.skills.chains.name}点名的成员靠近队友分摊。`)
        : `${bossDef.name}即将在未归之门现身，调整站位准备迎战。`;
    } else if (session.phase === 'cleared') {
      stageTitle = '戏台通关';
      stageHint = '终幕首领的残影已散去，本次解锁的无属性幻化已发放。';
    } else {
      stageTitle = '戏台失败';
      stageHint = session.reason ?? '队伍未能完成本次戏台试演。';
    }
    const boons = ROGUE_BOONS.filter(def => (session.boons[def.id] ?? 0) > 0)
      .map(def => ({ id: def.id, name: def.name, count: session.boons[def.id] }));
    const choices: RogueChoiceView[] = session.phase === 'draft'
      ? session.draftChoices.map(id => {
        const def = rogueBoonDef(id);
        return { id, name: def.name, desc: def.desc };
      })
      : [];
    const view: RogueSessionView = {
      id: session.id,
      phase: session.phase,
      stage: Math.min(session.stageIndex + 1, ROGUE.totalStages),
      totalStages: ROGUE.totalStages,
      stageTitle,
      stageHint,
      remainingMs: Math.max(0, session.endsAt - now),
      elapsedMs: Math.max(0, now - session.startedAt),
      members,
      boons,
      lives: session.lives,
      choices,
      ...(session.draftDeadline !== undefined && session.phase === 'draft'
        ? { draftInMs: Math.max(0, session.draftDeadline - now) } : {}),
      ...(session.notice && (session.noticeUntil ?? 0) > now ? { notice: session.notice } : {}),
      ...(session.reward ? { reward: session.reward } : {}),
      ...(session.reason ? { reason: session.reason } : {}),
      ...(session.outcomeAt !== undefined ? { returnInMs: Math.max(0, session.outcomeAt - now) } : {}),
    };
    if (boss && boss.inWorld && !boss.dead) {
      view.boss = {
        id: boss.id, name: boss.name, hp: boss.hp, maxHp: boss.maxHp,
        shielded: !!boss.trialShield, adds: session.shieldAdds.size,
      };
    }
    return view;
  }

  private broadcastRogueCast(session: RogueSession, bossId: number, cast: BossCast | null): void {
    for (const p of this.onlineRogueMembers(session)) p.conn.send({ t: 'bossCast', id: bossId, cast });
  }

  private setRogueNotice(session: RogueSession, text: string, now: number, durationMs: number): void {
    session.notice = text;
    session.noticeUntil = now + durationMs;
    session.publishAt = 0;
  }

  private publishRogue(session: RogueSession, now: number): void {
    for (const p of this.onlineRogueMembers(session)) this.sendRogueInfo(p, now);
    session.publishAt = now + 250;
  }

  private rogueSessionOf(characterId: number): RogueSession | undefined {
    const id = this.rogueByCharacter.get(characterId);
    return id !== undefined ? this.rogueSessions.get(id) : undefined;
  }

  /** 测试和只读状态检查用。 */
  rogueSnapshot(trialId: number): { phase: RoguePhase; stageIndex: number; bossIndex: number; lives: number; boons: RogueBoons } | undefined {
    const s = this.rogueSessions.get(trialId);
    return s ? { phase: s.phase, stageIndex: s.stageIndex, bossIndex: s.bossIndex, lives: s.lives, boons: { ...s.boons } } : undefined;
  }

  // ---- 广播 ----

  private broadcastCast(session: DungeonSession, bossId: number, cast: BossCast | null): void {
    for (const p of this.onlineMembers(session)) p.conn.send({ t: 'bossCast', id: bossId, cast });
  }

  private setNotice(session: DungeonSession, text: string, now: number, durationMs: number): void {
    session.notice = text;
    session.noticeUntil = now + durationMs;
    session.publishAt = 0;
  }

  private publish(session: DungeonSession, now: number): void {
    for (const p of this.onlineMembers(session)) this.sendInfo(p, now);
    session.publishAt = now + 250;
  }

  private sessionOf(characterId: number): DungeonSession | undefined {
    const id = this.byCharacter.get(characterId);
    return id !== undefined ? this.sessions.get(id) : undefined;
  }

  /** 测试和只读状态检查用。 */
  sessionSnapshot(trialId: number): { phase: string; waveIndex: number; bossIndex: number; bossStage: number; adds: number } | undefined {
    const s = this.sessions.get(trialId);
    return s ? { phase: s.phase, waveIndex: s.waveIndex, bossIndex: s.bossIndex, bossStage: s.bossStage, adds: s.shieldAdds.size } : undefined;
  }
}

/** 以北京时间（UTC+8，无夏令时）的日期字符串作为每日次数的分界。 */
export function dayKey(wallMs: number): string {
  return new Date(wallMs + 8 * 60 * 60_000).toISOString().slice(0, 10);
}

/** 供后续测试构造同一日的时间戳。 */
export const DUNGEON_DAY_MS = DAY_MS;




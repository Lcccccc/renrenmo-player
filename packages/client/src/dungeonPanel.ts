import {
  COSMETICS, COSMETIC_SLOT_NAMES, DUNGEON, DUNGEON_BOSSES, DUNGEON_DIFFICULTIES, DUNGEON_DIFFICULTY_DEFS,
  DUNGEON_ERRORS, DUNGEON_ROOMS, DUNGEON_WAVES, ITEMS, ROGUE, ROGUE_BOONS, ROGUE_ENCOUNTERS, ROGUE_ERRORS,
  dungeonRewardFor, rogueBossDef,
} from '@mmo/shared';
import type {
  CosmeticSlot, DungeonDifficulty, DungeonInfo, DungeonSessionView, RogueBoonId, RogueInfo, RogueSessionView,
} from '@mmo/shared';
import type { Hud } from './hud';
import { itemIcon, uiIcon } from './ui';

type PanelHud = Pick<Hud, 'onBeforePanelOpen' | 'hideItemTooltip' | 'closePanels' | 'setExternalPanel'>;
export type DungeonRequest =
  | { t: 'dungeonEnter'; difficulty: DungeonDifficulty }
  | { t: 'dungeonLeave' }
  | { t: 'dungeonSync' }
  | { t: 'rogueEnter' }
  | { t: 'rogueLeave' }
  | { t: 'rogueSync' }
  | { t: 'rogueChoice'; choice: RogueBoonId }
  | { t: 'rogueCosmetic'; slot: CosmeticSlot; id: string | null };

type PanelMode = 'gate' | 'rogue';

function node<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}

function button(text: string, action: () => void, cls = 'dungeon-btn'): HTMLButtonElement {
  const el = node('button', cls, text);
  el.type = 'button';
  el.onclick = action;
  return el;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60), s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 石溪遗境副本面板：未归之门（9 戏台 6 波 3 首领）与百相戏台（1–4 人随机幻化本）。 */
export class DungeonPanel {
  private readonly dialog = node('dialog', 'game-panel story-dialog dungeon-panel');
  private readonly content = node('div', 'dungeon-content');
  private readonly message = node('div', 'dungeon-message');
  private info: DungeonInfo | null = null;
  private rogueInfo: RogueInfo | null = null;
  private mode: PanelMode = 'gate';
  private difficulty: DungeonDifficulty = 'normal';
  private messageTimer?: number;
  onNotice?: (text: string) => void;

  constructor(
    private readonly hud: PanelHud,
    private readonly send: (msg: DungeonRequest) => boolean,
  ) {
    const header = node('header', 'panel-header');
    const title = node('h2', 'panel-title', '石溪遗境副本');
    title.id = 'dungeon-title';
    this.dialog.setAttribute('aria-labelledby', title.id);
    const close = button('', () => this.close(), 'panel-close');
    close.ariaLabel = '关闭副本';
    close.append(uiIcon('close'));
    header.append(title, close);
    this.message.setAttribute('role', 'status');
    this.dialog.append(header, this.content, this.message);
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.close(); });
    this.dialog.addEventListener('keydown', event => event.stopPropagation());
    document.body.append(this.dialog);
  }

  get open(): boolean { return this.dialog.open; }

  show(): void {
    this.hud.onBeforePanelOpen?.();
    this.hud.hideItemTooltip();
    this.hud.closePanels();
    this.message.textContent = '';
    this.content.scrollTop = 0;
    this.dialog.showModal();
    this.hud.setExternalPanel(true);
    const gateOk = this.send({ t: 'dungeonSync' });
    const rogueOk = this.send({ t: 'rogueSync' });
    if (!gateOk && !rogueOk && !this.info && !this.rogueInfo) this.showMessage('当前无法连接副本服务。');
    this.render();
  }

  toggle(): void { if (this.open) this.close(); else this.show(); }

  close(): void {
    if (!this.open) return;
    this.dialog.close();
    this.hud.setExternalPanel(false);
  }

  dispose(): void {
    if (this.messageTimer !== undefined) window.clearTimeout(this.messageTimer);
    this.messageTimer = undefined;
    this.close();
    this.dialog.remove();
  }

  setState(info: DungeonInfo): void {
    this.info = info;
    if (info.session) {
      this.difficulty = info.session.difficulty;
      this.mode = 'gate';
    }
    if (this.open) this.render();
  }

  setRogueState(info: RogueInfo): void {
    this.rogueInfo = info;
    if (info.session) this.mode = 'rogue';
    if (this.open) this.render();
  }

  error(reason: string, rogue = false): void {
    const table = rogue ? ROGUE_ERRORS : DUNGEON_ERRORS;
    const text = table[reason as keyof typeof table] ?? (rogue ? '戏台操作没有成功，请稍后再试。' : '副本操作没有成功，请稍后再试。');
    this.showMessage(text);
    this.onNotice?.(text);
  }

  private showMessage(text: string): void {
    this.message.textContent = text;
    if (this.messageTimer !== undefined) window.clearTimeout(this.messageTimer);
    this.messageTimer = window.setTimeout(() => { this.message.textContent = ''; this.messageTimer = undefined; }, 4200);
  }

  private request(msg: DungeonRequest): void {
    if (!this.send(msg)) this.showMessage('当前无法发送请求，请稍后再试。');
  }

  private render(): void {
    const scroll = this.content.scrollTop;
    const wrap = node('div', 'dungeon-page');
    wrap.append(this.renderModeTabs());
    if (this.mode === 'gate') {
      const info = this.info;
      if (!info) wrap.append(node('p', 'dungeon-empty', '正在读取未归之门的回响……'));
      else {
        const session = info.session;
        wrap.append(this.renderSummary(info));
        if (session) wrap.append(this.renderSession(session, info));
        else wrap.append(this.renderPicker(info));
        wrap.append(this.renderRecords(info));
      }
    } else {
      const info = this.rogueInfo;
      if (!info) wrap.append(node('p', 'dungeon-empty', '正在读取百相戏台的灯火……'));
      else {
        const session = info.session;
        wrap.append(this.renderRogueSummary(info));
        if (session) wrap.append(this.renderRogueSession(session, info));
        else wrap.append(this.renderRoguePicker(info));
        wrap.append(this.renderCosmetics(info));
        wrap.append(this.renderRogueRecords(info));
      }
    }
    this.content.replaceChildren(wrap);
    this.content.scrollTop = scroll;
  }

  private renderModeTabs(): HTMLElement {
    const tabs = node('div', 'dungeon-mode-tabs');
    const gate = button('未归之门', () => { this.mode = 'gate'; this.render(); }, 'dungeon-mode-tab');
    gate.dataset.mode = 'gate';
    gate.setAttribute('aria-pressed', String(this.mode === 'gate'));
    const rogue = button('百相戏台 · 随机', () => { this.mode = 'rogue'; this.render(); }, 'dungeon-mode-tab');
    rogue.dataset.mode = 'rogue';
    rogue.setAttribute('aria-pressed', String(this.mode === 'rogue'));
    tabs.append(gate, rogue);
    return tabs;
  }

  private renderSummary(info: DungeonInfo): HTMLElement {
    const card = node('section', 'dungeon-card dungeon-summary');
    const text = node('div', 'dungeon-summary-text');
    text.append(
      node('p', 'dungeon-subtitle', DUNGEON.subtitle),
      node('p', 'dungeon-meta', `队伍：${info.partySize}/4 人${info.inParty ? (info.leader ? ' · 你是队长' : ' · 等待队长开启') : ' · 未组队（单人模式）'}`),
      node('p', 'dungeon-meta', `今日次数：${info.day.attempts}/${info.day.limit} · 已通关 ${info.day.clears} 次 · 当前奖励系数 ×${info.day.scale}`),
    );
    card.append(text);
    return card;
  }

  private renderPicker(info: DungeonInfo): HTMLElement {
    const wrap = node('div', 'dungeon-picker');
    const tabs = node('div', 'dungeon-tabs');
    for (const id of DUNGEON_DIFFICULTIES) {
      const def = DUNGEON_DIFFICULTY_DEFS[id];
      const tab = button(def.name, () => { this.difficulty = id; this.render(); }, 'dungeon-tab');
      tab.setAttribute('aria-pressed', String(this.difficulty === id));
      tab.dataset.difficulty = id;
      tabs.append(tab);
    }
    wrap.append(tabs);
    const def = DUNGEON_DIFFICULTY_DEFS[this.difficulty];
    const detail = node('section', 'dungeon-card dungeon-difficulty');
    detail.append(
      node('strong', 'dungeon-difficulty-name', `${def.name}难度`),
      node('p', 'dungeon-difficulty-tag', def.tagline),
      node('p', 'dungeon-meta', `最低等级 ${def.minLevel} · 限时 ${Math.round(DUNGEON.timeLimitMs / 60000)} 分钟 · 单人可进入（含 1 次自动复活）`),
    );
    const waves = node('div', 'dungeon-waves');
    DUNGEON_WAVES.forEach((wave, i) => {
      waves.append(node('span', 'dungeon-wave-chip', `${i + 1}. ${wave.name.replace(/^第.波 · /, '')}`));
    });
    detail.append(node('div', 'dungeon-section-label', '波次与首领'), waves,
      node('p', 'dungeon-hint', `路线：${DUNGEON_ROOMS.map(r => r.name).join(' → ')}。${DUNGEON_WAVES.length} 波守军之后依次迎战 ${DUNGEON_BOSSES.map(b => `${b.name}（Lv.${b.level}）`).join(' → ')}；难度逐级提高，每位首领血量降到阶段点时会开盾召唤护卫，必须先清掉护卫再输出首领。`),
    );
    const reward = dungeonRewardFor(this.difficulty, info.day.clears);
    const rewardRow = node('div', 'dungeon-rewards');
    const gold = node('span', 'dungeon-reward-item');
    gold.append(itemIcon('gold'), document.createTextNode(`金币 ×${reward.gold}`));
    rewardRow.append(gold, node('span', 'dungeon-reward-item', `经验 +${reward.xp}`));
    for (const stack of reward.items) {
      const span = node('span', 'dungeon-reward-item');
      span.append(itemIcon(stack.item), document.createTextNode(`${ITEMS[stack.item].name} ×${stack.count}`));
      rewardRow.append(span);
    }
    detail.append(node('div', 'dungeon-section-label', `通关奖励（系数 ×${reward.scale}）`), rewardRow,
      node('p', 'dungeon-hint', '首领倒下后还会在地上留下额外队伍战利品，通关全员均可拾取。'),
    );
    const option = info.options[this.difficulty];
    const enter = button(info.session ? '副本中' : `进入${def.name}副本`, () => this.request({ t: 'dungeonEnter', difficulty: this.difficulty }), 'dungeon-enter');
    enter.disabled = !info.leader || !option.ok || info.day.attempts >= info.day.limit;
    if (!option.ok && option.problem) enter.title = DUNGEON_ERRORS[option.problem] ?? '';
    else if (info.day.attempts >= info.day.limit) enter.title = DUNGEON_ERRORS.attemptsExhausted;
    else if (!info.leader) enter.title = DUNGEON_ERRORS.notLeader;
    detail.append(enter);
    if (!option.ok && option.problem) detail.append(node('p', 'dungeon-warning', DUNGEON_ERRORS[option.problem] ?? '当前无法进入。'));
    else if (!option.ok) detail.append(node('p', 'dungeon-hint', '这是当前角色暂未满足的条件。'));
    else if (!info.leader) detail.append(node('p', 'dungeon-hint', '由队长点击进入，全队将一起传送。'));
    wrap.append(detail);
    return wrap;
  }

  private renderSession(session: DungeonSessionView, info: DungeonInfo): HTMLElement {
    const card = node('section', 'dungeon-card dungeon-session');
    const phaseText = session.phase === 'waves' ? session.waveName
      : session.phase === 'boss' ? `首领战 · ${session.boss?.name ?? session.waveName}`
      : session.phase === 'cleared' ? '副本通关' : '副本失败';
    const head = node('div', 'dungeon-session-head');
    head.append(node('strong', 'dungeon-session-title', phaseText),
      node('span', 'dungeon-session-clock', `剩余 ${formatClock(session.remainingMs)}`));
    card.append(head);
    if (session.phase === 'waves') {
      card.append(node('p', 'dungeon-hint', session.waveHint));
      card.append(node('p', 'dungeon-meta', `波次 ${session.wave}/${session.totalWaves}`));
    } else if (session.phase === 'boss' && !session.boss) {
      card.append(node('p', 'dungeon-hint', session.waveHint));
    }
    if (session.boss) {
      const boss = session.boss;
      const row = node('div', 'dungeon-boss');
      const name = node('strong', 'dungeon-boss-name', `${boss.name} · 首领 ${boss.index}/${boss.total} · 阶段 ${boss.phase}/${boss.maxPhase}${boss.shielded ? ' · 壁垒护盾' : ''}`);
      const bar = node('div', 'dungeon-boss-bar');
      const fill = node('span', 'dungeon-boss-fill');
      fill.style.width = `${Math.max(0, Math.min(100, boss.hp / Math.max(1, boss.maxHp) * 100))}%`;
      bar.append(fill);
      row.append(name, node('span', 'dungeon-boss-hp', `${Math.ceil(boss.hp)} / ${boss.maxHp}`), bar);
      if (boss.adds > 0) row.append(node('span', 'dungeon-boss-adds', `护卫剩余 ${boss.adds}`));
      card.append(row);
    }
    if (session.notice) card.append(node('p', 'dungeon-notice', session.notice));
    const members = node('div', 'dungeon-members');
    for (const m of session.members) {
      members.append(node('span', `dungeon-member${m.dead ? ' dead' : ''}${m.leader ? ' leader' : ''}`,
        `${m.name} · Lv.${m.level}${m.dead ? '（倒地）' : ''}${m.leader ? ' · 队长' : ''}`));
    }
    card.append(node('div', 'dungeon-section-label', '队伍成员'), members);
    if (session.reward) {
      const rewardRow = node('div', 'dungeon-rewards');
      const gold = node('span', 'dungeon-reward-item');
      gold.append(itemIcon('gold'), document.createTextNode(`金币 ×${session.reward.gold}`));
      rewardRow.append(gold, node('span', 'dungeon-reward-item', `经验 +${session.reward.xp}`));
      for (const stack of session.reward.items) {
        const span = node('span', 'dungeon-reward-item');
        span.append(itemIcon(stack.item), document.createTextNode(`${ITEMS[stack.item].name} ×${stack.count}`));
        rewardRow.append(span);
      }
      card.append(node('div', 'dungeon-section-label', '本次奖励'), rewardRow);
    }
    if (session.phase === 'waves' || session.phase === 'boss') {
      card.append(button('离开副本', () => this.request({ t: 'dungeonLeave' }), 'dungeon-leave danger'));
    } else if (session.returnInMs !== undefined) {
      card.append(node('p', 'dungeon-hint', `将在 ${Math.ceil(session.returnInMs / 1000)} 秒后返回石溪遗境。`));
    }
    if (!info.inParty) card.append(node('p', 'dungeon-hint', '单人模式：首次倒地会在 3 秒后自动复活一次。'));
    return card;
  }

  private renderRecords(info: DungeonInfo): HTMLElement {
    const card = node('section', 'dungeon-card dungeon-records');
    card.append(node('div', 'dungeon-section-label', '今日最快通关榜'));
    if (info.records.length === 0) card.append(node('p', 'dungeon-empty', '今日还没有通关记录。'));
    else {
      const list = node('ol', 'dungeon-record-list');
      for (const record of info.records) {
        const diff = DUNGEON_DIFFICULTY_DEFS[record.difficulty].name;
        list.append(node('li', 'dungeon-record', `${diff} · ${record.names} · ${formatClock(record.elapsedMs)}`));
      }
      card.append(list);
    }
    return card;
  }

  // ---- 百相戏台 · 随机演练副本 ----

  private renderRogueSummary(info: RogueInfo): HTMLElement {
    const card = node('section', 'dungeon-card dungeon-summary rogue-summary');
    const text = node('div', 'dungeon-summary-text');
    text.append(
      node('p', 'dungeon-subtitle', ROGUE.subtitle),
      node('p', 'dungeon-meta', `队伍：${info.partySize}/${ROGUE.partySize} 人${info.inParty ? (info.leader ? ' · 你是队长' : ' · 队长开启后全队进入') : ' · 未组队（单人随机）'}`),
      node('p', 'dungeon-meta', `演练副本 · 无每日次数 · 不产出属性奖励 · 通关解锁无属性幻化（${info.cosmetics.unlocked.length}/${COSMETICS.length}）`),
    );
    card.append(text);
    return card;
  }

  private renderRoguePicker(info: RogueInfo): HTMLElement {
    const wrap = node('div', 'dungeon-picker rogue-picker');
    const detail = node('section', 'dungeon-card dungeon-difficulty rogue-difficulty');
    detail.append(
      node('strong', 'dungeon-difficulty-name', `${ROGUE.name}`),
      node('p', 'dungeon-difficulty-tag', '随机的戏台、随机的怪群、三选一的戏签，和一位随机登场的首领残影。'),
      node('p', 'dungeon-meta', `最低等级 ${ROGUE.minLevel} · ${ROGUE.totalStages} 幕（${ROGUE.battleStages} 幕随机戏台 + 1 幕随机首领）· 限时 ${Math.round(ROGUE.timeLimitMs / 60000)} 分钟 · 1–4 人，单人可进入`),
    );
    const featureRow = node('div', 'dungeon-waves');
    for (const label of [`${ROGUE.totalStages} 幕随机流程`, '随机戏台与怪群', '清场三选一戏签', '随机终幕首领', '无属性幻化奖励']) {
      featureRow.append(node('span', 'dungeon-wave-chip', label));
    }
    detail.append(node('div', 'dungeon-section-label', '玩法流程'), featureRow,
      node('p', 'dungeon-hint', '每幕在 8 间戏台中随机选择 5 间作为前五幕，每间戏台从 8 种小怪群里随机开演；清空戏台后全队三选一共享戏签（每位成员可点选）：炽焰增伤可叠加，坚壁减伤最多 4 层，余烬增加团灭重燃次数，回春立即回血并在每幕开场恢复，狂戏增伤更高但承伤也提高。终幕在未归之门随机迎战一位首领残影，只有一道壁垒与召唤护卫。'),
      node('p', 'dungeon-hint', `全队共享 ${ROGUE.timeLimitMs / 60000} 分钟限时与余烬重燃次数；合适等级角色入场约 10–15 分钟通关，高等级角色可以更快通关。通关后全队解锁同一件无属性幻化，优先选择所有人都还没有的；奖励不加属性，只能在角色外观上显示武器或周身光影。`),
    );
    const boons = node('div', 'dungeon-waves');
    for (const boon of ROGUE_BOONS) boons.append(node('span', 'dungeon-wave-chip', boon.name));
    detail.append(node('div', 'dungeon-section-label', '可选择的戏签'), boons,
      node('p', 'dungeon-hint', ROGUE_BOONS.map(b => `${b.name}：${b.desc}`).join(' ')),
    );
    const encounters = node('div', 'dungeon-waves');
    for (const encounter of ROGUE_ENCOUNTERS) encounters.append(node('span', 'dungeon-wave-chip', encounter.name));
    detail.append(node('div', 'dungeon-section-label', '随机小怪群'), encounters,
      node('p', 'dungeon-hint', `终幕首领残影：${[0, 1, 2].map(i => rogueBossDef(i).name).join(' / ')}。怪物与首领复用现有副本敌人，没有额外属性掉落。`),
    );
    const enter = button('进入百相戏台', () => this.request({ t: 'rogueEnter' }), 'dungeon-enter');
    const option = info.option;
    enter.disabled = !info.leader || !option.ok;
    if (!option.ok && option.problem) enter.title = ROGUE_ERRORS[option.problem] ?? '';
    else if (!info.leader) enter.title = ROGUE_ERRORS.notLeader;
    detail.append(enter);
    if (!option.ok && option.problem) detail.append(node('p', 'dungeon-warning', ROGUE_ERRORS[option.problem] ?? '当前无法进入。'));
    else if (!option.ok) detail.append(node('p', 'dungeon-hint', '这是当前角色暂未满足的条件。'));
    else if (!info.leader) detail.append(node('p', 'dungeon-hint', '由队长点击进入，全队将直接传送到第一幕戏台。'));
    else detail.append(node('p', 'dungeon-hint', `进入后全队直接传送到第 1 幕戏台；没有每日次数限制，失败可以立刻重来。`));
    wrap.append(detail);
    return wrap;
  }

  private renderRogueSession(session: RogueSessionView, info: RogueInfo): HTMLElement {
    const card = node('section', 'dungeon-card dungeon-session rogue-session');
    const head = node('div', 'dungeon-session-head');
    head.append(node('strong', 'dungeon-session-title', session.stageTitle),
      node('span', 'dungeon-session-clock', `剩余 ${formatClock(session.remainingMs)}`));
    card.append(head,
      node('p', 'dungeon-meta', `第 ${session.stage}/${session.totalStages} 幕 · 余烬重燃 ×${session.lives} · 已进行 ${formatClock(session.elapsedMs)}`),
      node('p', 'dungeon-hint', session.stageHint),
    );
    const boons = node('div', 'dungeon-waves');
    if (session.boons.length === 0) boons.append(node('span', 'dungeon-wave-chip', '尚未获得戏签'));
    else for (const boon of session.boons) boons.append(node('span', 'dungeon-wave-chip', `${boon.name} ×${boon.count}`));
    card.append(node('div', 'dungeon-section-label', '本局戏签'), boons);
    if (session.boss) {
      const boss = session.boss;
      const row = node('div', 'dungeon-boss');
      const name = node('strong', 'dungeon-boss-name', `${boss.name}${boss.shielded ? ' · 壁垒护盾' : ''}${boss.adds > 0 ? ` · 护卫 ${boss.adds}` : ''}`);
      const bar = node('div', 'dungeon-boss-bar');
      const fill = node('span', 'dungeon-boss-fill');
      fill.style.width = `${Math.max(0, Math.min(100, boss.hp / Math.max(1, boss.maxHp) * 100))}%`;
      bar.append(fill);
      row.append(name, node('span', 'dungeon-boss-hp', `${Math.ceil(boss.hp)} / ${boss.maxHp}`), bar);
      card.append(row);
    }
    if (session.phase === 'draft' && session.choices.length) {
      const draft = node('div', 'rogue-draft');
      const label = node('div', 'dungeon-section-label', `三选一戏签${session.draftInMs !== undefined ? ` · ${Math.ceil(session.draftInMs / 1000)} 秒后自动选择` : ''}`);
      const list = node('div', 'rogue-choices');
      for (const choice of session.choices) {
        const btn = button('', () => this.request({ t: 'rogueChoice', choice: choice.id }), 'rogue-choice');
        btn.append(node('strong', 'rogue-choice-name', choice.name), node('span', 'rogue-choice-desc', choice.desc));
        list.append(btn);
      }
      draft.append(label, list, node('p', 'dungeon-hint', '全队共享所选戏签，每位成员均可点选。'));
      card.append(draft);
    }
    if (session.notice) card.append(node('p', 'dungeon-notice', session.notice));
    const members = node('div', 'dungeon-members');
    for (const m of session.members) {
      members.append(node('span', `dungeon-member${m.dead ? ' dead' : ''}${m.leader ? ' leader' : ''}`,
        `${m.name} · Lv.${m.level}${m.dead ? '（倒地）' : ''}${m.leader ? ' · 队长' : ''}${m.online ? '' : ' · 离线'}`));
    }
    card.append(node('div', 'dungeon-section-label', '队伍成员'), members);
    if (session.reward) {
      const reward = session.reward;
      const row = node('div', 'dungeon-rewards rogue-reward');
      if (reward.cosmeticId) {
        row.append(node('span', 'dungeon-reward-item', `解锁无属性幻化：${reward.name ?? reward.cosmeticId}${reward.desc ? ` — ${reward.desc}` : ''}`));
      } else if (reward.allOwned) {
        row.append(node('span', 'dungeon-reward-item', '全部幻化均已解锁，本次仍可自由搭配穿戴。'));
      }
      card.append(node('div', 'dungeon-section-label', '本次奖励'), row);
    }
    if (session.phase === 'battle' || session.phase === 'draft' || session.phase === 'boss') {
      card.append(button('离开戏台', () => this.request({ t: 'rogueLeave' }), 'dungeon-leave danger'));
    } else if (session.returnInMs !== undefined) {
      card.append(node('p', 'dungeon-hint', `将在 ${Math.ceil(session.returnInMs / 1000)} 秒后返回石溪遗境。`));
    }
    if (!info.inParty) card.append(node('p', 'dungeon-hint', '单人随机：全队倒地时先消耗余烬重燃（初始 1 次），余烬用完才失败。'));
    return card;
  }

  private renderCosmetics(info: RogueInfo): HTMLElement {
    const card = node('section', 'dungeon-card dungeon-records rogue-cosmetics');
    card.append(node('div', 'dungeon-section-label', `无属性幻化（已解锁 ${info.cosmetics.unlocked.length}/${COSMETICS.length}）`));
    card.append(node('p', 'dungeon-hint', '幻化只改变武器与周身的光影，不提供属性加成。通关百相戏台随机解锁；解锁后可随时在这里装备或卸下。'));
    const slots: CosmeticSlot[] = ['weapon', 'body'];
    for (const slot of slots) {
      const equipped = slot === 'weapon' ? info.cosmetics.weapon : info.cosmetics.body;
      const group = node('div', 'rogue-cosmetic-group');
      group.append(node('strong', 'rogue-cosmetic-slot', `${COSMETIC_SLOT_NAMES[slot]}${equipped ? ' · 已装备' : ''}`));
      const grid = node('div', 'rogue-cosmetic-grid');
      for (const def of COSMETICS.filter(c => c.slot === slot)) {
        const unlocked = info.cosmetics.unlocked.includes(def.id);
        const isEquipped = equipped === def.id;
        const item = node('div', `rogue-cosmetic${unlocked ? '' : ' locked'}${isEquipped ? ' equipped' : ''}`);
        const swatch = node('span', 'rogue-cosmetic-swatch');
        swatch.style.background = `radial-gradient(circle at 35% 30%, #${def.core.toString(16).padStart(6, '0')}, #${def.color.toString(16).padStart(6, '0')} 60%, #0c100f 100%)`;
        const text = node('div', 'rogue-cosmetic-text');
        text.append(node('strong', 'rogue-cosmetic-name', `${def.name}${isEquipped ? ' · 已装备' : ''}`), node('span', 'rogue-cosmetic-desc', def.desc));
        const toggle = button(isEquipped ? '卸下' : unlocked ? '装备' : '未解锁', () => {
          this.request({ t: 'rogueCosmetic', slot, id: isEquipped ? null : def.id });
        }, 'rogue-cosmetic-btn');
        toggle.disabled = !unlocked;
        item.append(swatch, text, toggle);
        grid.append(item);
      }
      group.append(grid);
      card.append(group);
    }
    return card;
  }

  private renderRogueRecords(info: RogueInfo): HTMLElement {
    const card = node('section', 'dungeon-card dungeon-records rogue-records');
    card.append(node('div', 'dungeon-section-label', '百相戏台最快通关榜'));
    if (info.records.length === 0) card.append(node('p', 'dungeon-empty', '还没有通关记录，去演一场吧。'));
    else {
      const list = node('ol', 'dungeon-record-list');
      for (const record of info.records) {
        list.append(node('li', 'dungeon-record', `${record.names} · ${formatClock(record.elapsedMs)}`));
      }
      card.append(list);
    }
    return card;
  }
}
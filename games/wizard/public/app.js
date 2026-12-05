'use strict';
// 巫师对决 · 前端插件（MPA）
// 面板标记在同目录 panel.html，由服务器内联进 /g/wizard 后再加载本文件。
// IIFE 隔离 JS；document 级选择属性一律加 wz 前缀。
// 试玩与回放消费服务器生成的表现记录。render.js 处理动画和画布。
(() => {
const DEMO_SPELLS = ['fireball', 'shield', 'blast'];
const SPELL_KEYS = ['q', 'w', 'e'];
const OPENING_VITALS = Object.freeze({ hp: 100, focus: 5 });
const BATTLE_VISUALS = Object.freeze({ artStyle: 'handpainted', initialQuality: 'high' });
const SPRITES = '/games/wizard/sprites/';
const PREPARING_FRAME = '正在准备画面…';
const MISSING_BATTLE_RESOURCES = '画面资源未能加载，请刷新页面后重试。';
const PREPARE_TEXT = {
  plan: '正在整理本局素材…',
  download: '正在下载本局画面…',
  prime: '正在准备开场画面…',
  ready: '这局已准备好',
};
const battleAudio = globalThis.WizardAudio?.create();
function battleAudioHooksFor(guardians) {
  const context = { guardians: { a: guardians?.a || 'deer', b: guardians?.b || 'deer' } };
  return {
    onPlaybackEvents(events) { battleAudio?.playEvents(events, context); },
    onPlaybackStop() { battleAudio?.stop(); },
  };
}

let live = null;
let livePreparing = false;
let liveReady = false;
let liveSpells = [];
let knownPracticeLoadout = null;
let spellBarMarkup = '';
let replayPlayer = null;
let replayReady = false;
let replaySeeking = false;
let liveGeneration = 0;
let replayGeneration = 0;
let watchPending = false;
let frameResources = null;

function streamedAssetOptions() {
  if (!globalThis.WizardResourceIndex?.handpaintedOnly || !globalThis.WizardStageIndex || !globalThis.WizardStreamedAssets
      || !globalThis.WizardAssets?.prepare || !globalThis.WizardPresentation?.createTrack || !globalThis.WizardDirector?.createPlayback
      || !globalThis.WizardBoundedTransport || !globalThis.WizardFrameResidency) return undefined;
  if (!frameResources) {
    const transport = globalThis.WizardBoundedTransport.createTransport();
    const pool = globalThis.WizardFrameResidency.createPool({ loadImage: transport.loadImage });
    frameResources = { pool, transport };
  }
  return frameResources;
}

function showPreparation(prefix, phase, { message, completed, total, retry } = {}) {
  const overlay = $(prefix + 'Prepare');
  const retryButton = $(prefix + 'Retry');
  if (retryButton) {
    retryButton.hidden = !retry;
    retryButton.onclick = retry || null;
  }
  if (!overlay) return;
  const text = $(prefix + 'PrepareText');
  const count = $(prefix + 'PrepareCount');
  const progress = $(prefix + 'PrepareProgress');
  const label = message || PREPARE_TEXT[phase];
  const determinate = phase === 'download' && Number.isFinite(completed) && Number.isFinite(total) && total > 0;
  overlay.dataset.phase = phase;
  overlay.hidden = false;
  if (text.textContent !== label) text.textContent = label;
  count.hidden = !determinate;
  if (determinate) {
    const done = Math.max(0, Math.min(total, completed));
    count.textContent = `已备 ${done} 项／共 ${total} 项`;
    progress.value = Math.min(99, Math.floor(done * 100 / total));
  } else if (phase === 'ready') progress.value = 100;
  else progress.removeAttribute?.('value');
  progress.hidden = phase === 'error';
}

function hidePreparation(prefix) {
  const overlay = $(prefix + 'Prepare');
  const retry = $(prefix + 'Retry');
  if (overlay) overlay.hidden = true;
  if (retry) {
    retry.hidden = true;
    retry.onclick = null;
  }
}

function finishPreparation(prefix, isActive) {
  showPreparation(prefix, 'ready');
  setTimeout(() => {
    if (isActive()) hidePreparation(prefix);
  }, 450);
}

function setReplayControlsReady(ready) {
  replayReady = ready;
  for (const control of [$('wzRpPlay'), $('wzRpStep'), $('wzRpProgress'), ...document.querySelectorAll('[data-wz-speed]')]) {
    control.disabled = !ready;
  }
  if (!ready) setReplayPlayLabel(false);
}

// 巫师名称与手绘外观一次性确认，服务端一并创建和锁定。
function openWizardCreate() {
  const modal = $('wzAppearanceModal');
  if (modal.open) return;
  const name = $('wzAppearanceName');
  const error = $('wzAppearanceError');
  const list = $('wzAppearancePresets');
  const confirm = $('wzAppearanceConfirm');
  const cancel = $('wzAppearanceCancel');
  const close = $('wzAppearanceClose');
  const presets = WizardAppearancePresets;
  let chosen = null;
  let saving = false;
  name.value = '';
  error.textContent = '';
  list.innerHTML = presets.names.map((label, index) => `<button type="button" class="wz-preset" data-wz-preset="${index + 1}" aria-pressed="false"><img class="wz-preset-sprite" src="${SPRITES}${presets.filename(index + 1)}" alt="" /><span>${esc(label)}</span></button>`).join('');
  const buttons = Array.from(list.querySelectorAll('[data-wz-preset]'));
  const updateConfirm = () => { confirm.disabled = saving || chosen === null || !name.value.trim(); };
  for (const button of buttons) button.addEventListener('click', () => {
    chosen = Number(button.dataset.wzPreset);
    for (const candidate of buttons) candidate.setAttribute('aria-pressed', String(candidate === button));
    error.textContent = '';
    updateConfirm();
  });
  name.oninput = () => { error.textContent = ''; updateConfirm(); };
  cancel.onclick = close.onclick = () => { if (!saving) modal.close(); };
  modal.oncancel = event => { if (saving) event.preventDefault(); };
  updateConfirm();
  $('wzAppearanceForm').onsubmit = async event => {
    event.preventDefault();
    const wizardName = name.value.trim();
    if (saving || !wizardName || !presets.isPreset(chosen)) return;
    saving = true;
    error.textContent = '';
    updateConfirm();
    confirm.textContent = '正在创建…';
    const controls = [name, cancel, close, ...buttons];
    for (const control of controls) control.disabled = true;
    try {
      const chk = await apiFetch('GET', '/api/games/wizard/name-check?name=' + encodeURIComponent(wizardName));
      if (!chk.ok || !chk.available) {
        error.textContent = chk.error || '该名称已被其他巫师占用，换一个吧';
        return;
      }
      const result = await apiFetch('POST', '/api/games/wizard/create', { name: wizardName, appearance: { kind: 'preset', preset: chosen } });
      if (!result.ok) {
        error.textContent = result.error || '巫师创建失败，请重试';
        return;
      }
    } catch {
      error.textContent = '巫师创建失败，请重试';
      return;
    } finally {
      saving = false;
      for (const control of controls) control.disabled = false;
      confirm.textContent = '创建巫师';
      updateConfirm();
    }
    modal.close();
    try {
      skipNextWizardAuthListRender = true;
      await refreshMe();
    } catch {
      toast('巫师已创建。请刷新页面查看。');
      return;
    } finally {
      skipNextWizardAuthListRender = false;
    }
    skipNextWizardListTabRender = true;
    showWzTab('wzmybot');
    renderWizardList();
    renderQuickStart();
    toast('巫师已创建，外观已锁定');
  };
  modal.showModal();
}
async function getAppearance(id) {
  const result = await apiFetch('GET', '/api/games/wizard/players/' + id + '/appearance');
  return result.ok ? result : { kind: 'preset', preset: 1 };
}

const { show: showWizardPanel } = makeTabs({
  panelClass: 'wz-panel', panelPrefix: 'wztab-',
  onTab: {
    wzleaderboard: loadLeaderboard,
    wzmybot: () => { if (skipNextWizardListTabRender) { skipNextWizardListTabRender = false; return; } renderWizardList(); },
    wzdetail: () => { if (skipNextWizardDetailTabRender) { skipNextWizardDetailTabRender = false; return; } showWizardDetail(); },
    wzplay: () => { loadOpponents(); updateWatchBtn(); syncSpellPreview(); },
  },
});

function closeReplay() {
  ++replayGeneration;
  battleAudio?.stopMusic?.();
  hidePreparation('wzRp');
  setReplayControlsReady(false);
  if (replayPlayer) {
    replayPlayer.destroy();
    replayPlayer = null;
    frameResources?.pool.trim();
  }
}

function closeLive() {
  ++liveGeneration;
  battleAudio?.stopMusic?.();
  livePreparing = false;
  liveReady = false;
  hidePreparation('wzPlay');
  held.clear();
  if (live) {
    live.destroy();
    live = null;
    frameResources?.pool.trim();
  }
  if ($('wzPlayResume')) $('wzPlayResume').hidden = true;
  syncSpellPreview();
}

function showWzTab(name) {
  if (name !== 'wzplay') {
    const hadLive = livePreparing || live || $('wzPlayPrepare')?.hidden === false;
    closeLive();
    if (hadLive) {
      $('wzPlayStatus').textContent = '选择对手，开始新一局。';
    }
  }
  if (name !== 'wzreplay') closeReplay();
  if ((name !== 'wzplay' && name !== 'wzreplay') || (name === 'wzreplay' && !replayPlayer)) {
    battleAudio?.stopMusic?.();
  }
  showWizardPanel(name);
}

// ============================================================
// 试玩与观战
// ============================================================
async function loadOpponents() {
  const sel = $('wzOppSel');
  if (!sel || sel.dataset.loaded) return;
  const r = await apiFetch('GET', '/api/games/wizard/opponents');
  if (!r.ok) return;
  sel.innerHTML = r.training.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}（训练对手）</option>`).join('');
  sel.dataset.loaded = '1';
}

function updateWatchBtn() {
  const btn = $('wzWatchBtn');
  if (!btn) return;
  const p = myPlayer('wizard');
  btn.disabled = watchPending || !p || !p.currentVersion;
  btn.title = !p ? '先创建巫师' : !p.currentVersion ? '先发布一版脚本（通过烟雾测试）' : '';
}

function setNarrowVitals(hpId, focusId, wizard = OPENING_VITALS) {
  const hp = Math.round(Math.max(0, Math.min(100, wizard.visualHp ?? wizard.hp)));
  const hpText = $(hpId + 'Text');
  const hpValue = hp + '/100';
  if (hpText.textContent !== hpValue) {
    $(hpId).style.width = hp + '%';
    hpText.textContent = hpValue;
  }
  const focus = Math.round(Math.max(0, Math.min(10, wizard.focus ?? 0)));
  const focusText = $(focusId + 'Text');
  const focusValue = focus + '/10';
  if (focusText.textContent !== focusValue) {
    $(focusId).textContent = '◆'.repeat(focus) + '◇'.repeat(10 - focus);
    focusText.textContent = focusValue;
  }
}

function usesNarrowHud(canvas) {
  return !canvas.parentElement?.classList.contains('wz-hud-in-canvas');
}

function renderSpellBar(spells, casting) {
  const el = $('wzSpellBar');
  if (!el) return;
  const html = spells.map((spell, i) => {
    const key = SPELL_KEYS[i].toUpperCase();
    const isCasting = casting?.spell === spell.id;
    const stateClass = isCasting ? ' wz-casting' : spell.cooldown > 0 ? ' wz-cooling' : '';
    const state = isCasting ? '施法中' : spell.cooldown > 0 ? `冷却 ${spell.cooldown.toFixed(1)}s` : spell.cooldown === 0 ? '就绪' : '';
    return `<button class="wz-spellbtn wz-spell-l${spell.level}${stateClass}" type="button" data-wz-spell="${esc(spell.id)}" aria-keyshortcuts="${key}"${state ? '' : ' disabled'}>`
      + `<kbd>${key}</kbd><span>${esc(spell.name)}</span>${state ? `<small>${state}</small>` : ''}</button>`;
  }).join('');
  if (html === spellBarMarkup) return;
  const focusedSpell = document.activeElement?.dataset?.wzSpell;
  spellBarMarkup = html;
  el.innerHTML = html;
  if (focusedSpell) el.querySelector(`[data-wz-spell="${CSS.escape(focusedSpell)}"]`)?.focus({ preventScroll: true });
}

function renderSpellPreview(ids) {
  renderSpellBar(ids.map((id, i) => ({ id, name: WizardRender.SPELL_NAME[id] || id, level: i + 1 })));
}

function syncSpellPreview() {
  if (livePreparing || liveReady) return;
  const isCurrentLoadout = knownPracticeLoadout && knownPracticeLoadout.playerId === myPlayer('wizard')?.id;
  renderSpellPreview(isCurrentLoadout ? knownPracticeLoadout.spells : DEMO_SPELLS);
}

const KEY_DIRS = {
  ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
};
const held = new Set();
const blockedDuringPreparation = new Set();
function currentDir() {
  let dx = 0, dy = 0;
  for (const k of held) { const d = KEY_DIRS[k]; if (d) { dx += d[0]; dy += d[1]; } }
  return dx || dy ? [dx, dy] : null;
}
// 伪全屏（浏览器不支持/拒绝原生 Fullscreen 时的兜底）没有原生 Esc 退出口。
// 只在伪全屏确实生效时接管 Escape；其余按键完全走原有试玩键盘控制。
function exitPseudoFullOnEscape(e) {
  if (!e || e.key !== 'Escape') return false;
  const wraps = document.querySelectorAll('.wz-stage-wrap.wz-pseudo-full');
  if (!wraps.length) return false;
  wraps.forEach((wrap) => wrap.classList.remove('wz-pseudo-full'));
  e.preventDefault();
  return true;
}
document.addEventListener('keydown', (e) => {
  if ($('wzAppearanceModal')?.open) return;
  if (exitPseudoFullOnEscape(e)) return;
  if (!$('wztab-wzplay').classList.contains('active')) return;
  if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const arrow = Object.hasOwn(KEY_DIRS, k);
  const spellSlot = SPELL_KEYS.indexOf(k);
  if (!arrow && spellSlot < 0) return;
  const target = e.target;
  const formControl = target?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName)
    || (target?.tagName === 'BUTTON' && !target.closest?.('.wz-practice-controls'));
  if (livePreparing || (liveReady && !live.playing())) {
    blockedDuringPreparation.add(k);
    if (!formControl && arrow) e.preventDefault();
    return;
  }
  if (!liveReady || formControl) return;
  if (arrow) e.preventDefault();
  // 新的按下可能发生在窗口失焦、未收到上一轮 keyup 之后。
  if (blockedDuringPreparation.has(k) && e.repeat) return;
  blockedDuringPreparation.delete(k);
  if (arrow) { held.add(k); live.setDir(currentDir()); return; }
  const spell = liveSpells[spellSlot];
  if (spell) live.cast(spell);
});
document.addEventListener('keyup', (e) => {
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  blockedDuringPreparation.delete(k);
  if (held.delete(k) && liveReady) live.setDir(currentDir());
});

// ============================================================
// 剧场：窄屏字幕、全屏、回放时间轴
// ============================================================
// 窄屏（画布 css 宽 <720，画内 HUD 被关闭）时，把最新一条字幕写到画布下方的 DOM 行。
// 导播层不在（极端旧缓存）时静默跳过，不影响结算与完整性判定。
function captionTextFor(ev, names) {
  const D = typeof WizardDirector !== 'undefined' ? WizardDirector : null;
  if (!D || typeof D.captionFor !== 'function') return '';
  const cap = D.captionFor(ev, names, (id) => (WizardRender.SPELL_NAME ? WizardRender.SPELL_NAME[id] : id));
  return cap && cap.text ? cap.text : '';
}
function showFrameCaption(id, frame) {
  const caption = frame.captions && frame.captions[frame.captions.length - 1];
  const name = caption && frame.names && frame.names[caption.slot];
  $(id).textContent = caption ? (name ? name + ' · ' : '') + caption.text : '';
}
function seatName(seat, display, shownNames, originalNames) {
  if (display && shownNames) {
    const side = display.left === seat ? 'left' : display.right === seat ? 'right' : null;
    if (side && shownNames[side]) return shownNames[side];
  }
  return seat === 'b' ? originalNames.right : originalNames.left;
}
// 全屏：优先原生 Fullscreen API；浏览器不支持（或拒绝）时退回铺满视口的 wz-pseudo-full。
function toggleFullscreen(wrap) {
  if (!wrap) return;
  if (wrap.classList.contains('wz-pseudo-full')) { wrap.classList.remove('wz-pseudo-full'); return; }
  const doc = document;
  const current = doc.fullscreenElement || doc.webkitFullscreenElement;
  if (current) {
    if (doc.exitFullscreen) doc.exitFullscreen();
    else if (doc.webkitExitFullscreen) doc.webkitExitFullscreen();
    return;
  }
  if (typeof wrap.requestFullscreen === 'function') {
    const pending = wrap.requestFullscreen();
    if (pending && typeof pending.catch === 'function') pending.catch(() => wrap.classList.add('wz-pseudo-full'));
  } else if (typeof wrap.webkitRequestFullscreen === 'function') {
    wrap.webkitRequestFullscreen();
  } else {
    wrap.classList.add('wz-pseudo-full');
  }
}
function setReplayPlayLabel(playing) {
  const btn = $('wzRpPlay');
  if (btn) btn.textContent = playing ? '⏸ 暂停' : '▶ 播放';
}
// 日志仅保留跳转之后的新事件，目标画面的字幕由 onFrame 重建。
function seekReplay(tick) {
  if (!replayReady) return;
  if (frameResources) {
    replayPlayer.seek(tick);
    setReplayPlayLabel(false);
    return;
  }
  const log = $('wzRpLog');
  if (log) log.innerHTML = '';
  $('wzRpCaption').textContent = '';
  replaySeeking = true;
  try { replayPlayer.seek(tick); } finally { replaySeeking = false; }
  if (log) log.innerHTML = '';
  setReplayPlayLabel(false);
}
const MARK_LABEL = { chant: '吟唱', hit: '命中', clash: '角力', ko: '击倒' };
function renderReplayMarks(list, endTick) {
  const layer = $('wzRpMarks');
  if (!layer) return;
  const span = Math.max(1, endTick || 1);
  layer.innerHTML = list.map((m) => {
    const percent = Math.max(0, Math.min(100, (m.tick / span) * 100));
    const label = MARK_LABEL[m.kind] || m.kind;
    const event = m.eventId == null ? '' : ` data-wz-event="${esc(m.eventId)}"`;
    return `<button type="button" class="wz-mark wz-mark-${esc(m.kind)}" data-wz-tick="${m.tick}"${event} style="left:${percent.toFixed(3)}%" title="${(m.tick / 10).toFixed(1)}s ${esc(label)}" aria-label="${(m.tick / 10).toFixed(1)}秒 ${esc(label)}"></button>`;
  }).join('');
  layer.querySelectorAll('[data-wz-tick]').forEach((btn) => btn.addEventListener('click', () => {
    if (!replayReady) return;
    if (!frameResources) replayPlayer.pause();
    if (btn.dataset.wzEvent && typeof replayPlayer.seekEvent === 'function') {
      const marker = list.find(item => String(item.eventId) === btn.dataset.wzEvent);
      const eventId = marker ? marker.eventId : btn.dataset.wzEvent;
      if (frameResources) replayPlayer.seekEvent(eventId);
      else {
        $('wzRpLog').innerHTML = '';
        replaySeeking = true;
        try { replayPlayer.seekEvent(eventId); } finally { replaySeeking = false; }
      }
    } else seekReplay(Number(btn.dataset.wzTick));
    setReplayPlayLabel(false);
  }));
}

function practiceClient(opened) {
  const { sessionId } = opened;
  let revision = opened.revision;
  let closed = false;
  return {
    initial: opened.initial,
    spellbook: opened.spellbook,
    maxTicks: opened.maxTicks,
    async step(input) {
      const result = await apiFetch('POST', '/api/games/wizard/practice/step', { sessionId, revision, ...input },
        { signal: typeof AbortSignal === 'function' ? AbortSignal.timeout?.(4500) : undefined });
      if (!result.ok && [409, 429, 503].includes(result.__status)) return null;
      if (!result.ok || result.revision !== revision + 1 || !Array.isArray(result.records)) {
        throw Object.assign(new Error(result.error || '对局数据不完整，请重新开始。'), { fatal: true });
      }
      revision = result.revision;
      return result;
    },
    close() {
      if (closed) return;
      closed = true;
      void apiFetch('POST', '/api/games/wizard/practice/close', { sessionId }, { keepalive: true }).catch(() => {});
    },
  };
}

async function startPlaying() {
  const training = $('wzOppSel')?.value;
  if (!training) return toast('请选择对手');
  battleAudio?.unlock();
  return prepareLive({ training });
}

async function prepareLive(intent) {
  closeReplay();
  closeLive();
  const generation = liveGeneration;
  const active = () => generation === liveGeneration;
  const status = $('wzPlayStatus');
  const playCanvas = $('wzPlayCanvas');
  const { training } = intent;
  let remote;
  const fail = (message, refresh = false) => {
    if (!active()) return;
    remote?.close();
    livePreparing = false;
    liveReady = false;
    syncSpellPreview();
    battleAudio?.stopMusic?.();
    if ($('wzPlayResume')) $('wzPlayResume').hidden = true;
    status.textContent = message;
    showPreparation('wzPlay', 'error', { message, retry: refresh ? undefined : () => {
      if (!active()) return;
      battleAudio?.unlock();
      return prepareLive(intent);
    } });
  };
  livePreparing = true;
  status.textContent = PREPARING_FRAME;
  $('wzPlayCaption').textContent = '';
  setNarrowVitals('wzHpMe', 'wzFocusMe');
  setNarrowVitals('wzHpOpp', 'wzFocusOpp');
  showPreparation('wzPlay', 'details', { message: '正在连接服务器准备对局…' });
  const assetOptions = streamedAssetOptions();
  if (!assetOptions) {
    fail(MISSING_BATTLE_RESOURCES, true);
    return;
  }
  let opened;
  try {
    opened = await apiFetch('POST', '/api/games/wizard/practice/start', { training },
      { signal: typeof AbortSignal === 'function' ? AbortSignal.timeout?.(8000) : undefined });
    if (!opened.ok) { fail(opened.error || '开局失败，请重试。'); return; }
    remote = practiceClient(opened);
    if (!active()) { remote.close(); return; }
  } catch {
    fail('连接服务器失败，请重试。');
    return;
  }
  const { training: def, spells: { a: spells, b: opponentSpells }, myName, appearances } = opened;
  const wizard = myPlayer('wizard');
  if (wizard) knownPracticeLoadout = { playerId: wizard.id, spells };
  showPreparation('wzPlay', 'plan');
  let sampledCaptions = false;
  let resourcePending = true;
  const audioHooks = battleAudioHooksFor({ a: appearances.a.guardian, b: 'deer' });
  liveSpells = spells;
  renderSpellPreview(spells);
  live = WizardRender.createLive(playCanvas, { remote, bot: { spells: opponentSpells }, mySpells: spells, myName, botName: def.name,
    artStyle: BATTLE_VISUALS.artStyle, appearances }, {
    ...BATTLE_VISUALS, ...audioHooks, assetOptions, battlePreparation: true,
    onPrepareProgress(progress) {
      if (active() && livePreparing) showPreparation('wzPlay', progress.phase, progress);
    },
    onReady(player) {
      if (!active() || !livePreparing) return;
      livePreparing = false;
      liveReady = true;
      resourcePending = false;
      finishPreparation('wzPlay', () => active() && liveReady);
      playCanvas.tabIndex = 0;
      if (document.hidden) {
        status.textContent = '已暂停，点击继续对局。';
        $('wzPlayResume').hidden = false;
        return;
      }
      status.textContent = '对局中…';
      player.play();
      void battleAudio?.startMusic?.();
      const focus = document.activeElement;
      if ($('wztab-wzplay').classList.contains('active')
          && (!focus || focus === document.body || focus === $('wzStartBtn') || focus === $('wzPlayRetry'))) {
        playCanvas.focus({ preventScroll: true });
      }
    },
    onResourceState({ pending }) {
      if (!active()) return;
      resourcePending = pending;
      if (pending) status.textContent = PREPARING_FRAME;
    },
    onFrame(frame) {
      if (!active()) return;
      if (frame.view && usesNarrowHud(playCanvas)) {
        setNarrowVitals('wzHpMe', 'wzFocusMe', frame.view.me);
        setNarrowVitals('wzHpOpp', 'wzFocusOpp', frame.view.opponent);
      }
      sampledCaptions = true;
      showFrameCaption('wzPlayCaption', frame);
      if (!liveReady) return;
      const paused = frame.status === 'paused';
      if ($('wzPlayResume')) $('wzPlayResume').hidden = !paused;
      if (paused) {
        held.clear();
        const notices = { stall: '画面停滞，已暂停。点击继续对局。', network: '连接暂时中断，点击继续对局。' };
        $('wzPlayStatus').textContent = notices[frame.pauseReason] || '已暂停，点击继续对局。';
      }
    },
    onTick({ over, view, events }) {
      if (!active()) return;
      if (liveReady && view) renderSpellBar(view.me.spells, view.me.casting);
      if (liveReady && !resourcePending && !over && view && live.playing()) status.textContent = `对局中… ${view.game.time.toFixed(1)}s`;
      if (!sampledCaptions && Array.isArray(events)) {
        for (const ev of events) {
          const text = captionTextFor(ev, { left: myName, right: def.name });
          if (text) $('wzPlayCaption').textContent = text;
        }
      }
    },
    onEnd({ over }) {
      if (!active()) return;
      remote.close();
      liveReady = false;
      syncSpellPreview();
      hidePreparation('wzPlay');
      const label = over.winner === 'a' ? '你赢了！' : over.winner === 'b' ? '你输了' : '平局';
      $('wzPlayStatus').textContent = `${label}（${over.reason === 'ko' ? '击倒' : over.reason === 'time' ? '时间到' : '判定'}）`;
      $('wzPlayCaption').textContent = '';
      held.clear();
    },
    onError(error) {
      fail(error?.fatal ? error.message : '画面准备失败，请重试。');
    },
  });
}

// 观战：让服务器用我已发布的脚本打一名训练对手，然后当回放看
async function watchMyScript() {
  if (watchPending) return;
  const sel = $('wzOppSel');
  const training = sel && sel.value;
  if (!training) return toast('请选择对手');
  const p = myPlayer('wizard');
  if (!p) return toast('先创建巫师');
  return requestReplay(async () => {
    watchPending = true;
    updateWatchBtn();
    try {
      const result = await apiFetch('POST', '/api/games/wizard/play', { training, presentation: true });
      if (!result.ok) return { error: result.error || '观战执行失败，请重试。' };
      const outcome = result.result === 'win' ? '你的脚本获胜' : result.result === 'loss' ? '对手获胜' : '平局';
      const reason = result.reason === 'ko' ? '击倒' : result.reason === 'time' ? '时间到' : '判定';
      return { payload: result.replay, names: { left: p.name, right: result.training.name },
        openingSummary: `观战：${outcome}（${reason}）` };
    } finally {
      watchPending = false;
      updateWatchBtn();
    }
  });
}

// ============================================================
// 回放
// ============================================================
async function openReplay(urlId) {
  return requestReplay(async () => {
    const match = await apiFetch('GET', '/api/games/wizard/matches/' + encodeURIComponent(urlId) + '/presentation');
    if (!match.ok) return { error: match.error || '回放加载失败，请重试。' };
    if (!match.replayAvailable) return { error: '这场对局没有可用的回放数据。', unavailable: true };
    return { payload: match.replay, names: { left: match.challengerName || '挑战者', right: match.challengedName || '被挑战者' } };
  });
}

function selectReplaySpeedButton(speed) {
  for (const button of document.querySelectorAll('[data-wz-speed]')) {
    const selected = button.dataset.wzSpeed === speed;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
}

function beginReplay() {
  closeReplay();
  showWzTab('wzreplay');
  $('wzRpMeName').textContent = '挑战者';
  $('wzRpOppName').textContent = '被挑战者';
  setNarrowVitals('wzRpHpLeft', 'wzRpFocusLeft');
  setNarrowVitals('wzRpHpRight', 'wzRpFocusRight');
  $('wzRpResult').textContent = PREPARING_FRAME;
  $('wzRpLog').innerHTML = '';
  $('wzRpMarks').innerHTML = '';
  $('wzRpCaption').textContent = '';
  $('wzRpProgress').value = '0';
  $('wzRpProgress').max = '0';
  $('wzRpTime').textContent = '0.0s';
  selectReplaySpeedButton('smart');
  return replayGeneration;
}

function replayPreparationError(message, retry) {
  battleAudio?.stopMusic?.();
  $('wzRpResult').textContent = message;
  setReplayControlsReady(false);
  showPreparation('wzRp', 'error', { message, retry });
}

async function requestReplay(load) {
  battleAudio?.unlock();
  const generation = beginReplay();
  showPreparation('wzRp', 'details', { message: '正在读取对局…' });
  let match;
  try { match = await load(); }
  catch { match = { error: '读取对局失败，请重试。' }; }
  if (generation !== replayGeneration) return;
  if (match.error) {
    replayPreparationError(match.error, match.unavailable ? undefined : () => {
      if (generation === replayGeneration) return requestReplay(load);
    });
    return;
  }
  showReplay(match.payload, match.names, match.openingSummary, generation);
}

function showReplay(payload, names, openingSummary = '', generation = beginReplay()) {
  const active = () => generation === replayGeneration;
  const assetOptions = streamedAssetOptions();
  const replayCanvas = $('wzReplayCanvas');
  const result = $('wzRpResult');
  const prog = $('wzRpProgress');
  $('wzRpMeName').textContent = names.left;
  $('wzRpOppName').textContent = names.right;
  showPreparation('wzRp', 'plan', { message: '正在整理回放…' });
  if (!assetOptions) {
    replayPreparationError(MISSING_BATTLE_RESOURCES);
    return;
  }
  let sampledCaptions = false;
  let pauseNotice = false;
  let preparing = true;
  const audioHooks = battleAudioHooksFor({
    a: payload.appearances?.a?.guardian,
    b: payload.appearances?.b?.guardian,
  });
  const player = WizardRender.createReplay(replayCanvas, payload, {
    ...BATTLE_VISUALS, ...audioHooks, assetOptions, battlePreparation: true,
    seatNames: { a: names.left, b: names.right },
    onPrepareProgress(progress) {
      if (!active() || !preparing) return;
      const message = progress.phase === 'plan' ? '正在整理回放…' : undefined;
      showPreparation('wzRp', progress.phase, { ...progress, message });
    },
    onReady(readyPlayer) {
      if (!active() || replayPlayer !== readyPlayer || !preparing) return;
      preparing = false;
      prog.max = String(readyPlayer.endTick());
      renderReplayMarks(readyPlayer.marks(), readyPlayer.endTick());
      setReplayControlsReady(true);
      finishPreparation('wzRp', () => active() && replayReady);
      result.textContent = openingSummary;
      if (!document.hidden) {
        readyPlayer.play();
        setReplayPlayLabel(readyPlayer.playing());
        void battleAudio?.startMusic?.();
      }
    },
    onFrame(frame) {
      if (generation !== replayGeneration) return;
      if (frame.view && usesNarrowHud(replayCanvas)) {
        setNarrowVitals('wzRpHpLeft', 'wzRpFocusLeft', frame.view.me);
        setNarrowVitals('wzRpHpRight', 'wzRpFocusRight', frame.view.opponent);
      }
      sampledCaptions = true;
      showFrameCaption('wzRpCaption', frame);
      if (!replayReady) return;
      if (typeof frame.playing === 'boolean') setReplayPlayLabel(frame.playing);
      if (frame.status === 'paused' && frame.pauseReason) {
        pauseNotice = true;
        $('wzRpResult').textContent = frame.pauseReason === 'stall'
          ? '画面停滞，已暂停。点击播放继续。' : '已暂停，点击播放继续。';
      } else if (frame.playing && pauseNotice) {
        pauseNotice = false;
        $('wzRpResult').textContent = '';
      }
    },
    onTick({ tick, clash, events, display, seeking, names: shownNames }) {
      if (generation !== replayGeneration) return;
      if (shownNames) { $('wzRpMeName').textContent = shownNames.left; $('wzRpOppName').textContent = shownNames.right; }
      prog.value = String(tick);
      $('wzRpTime').textContent = (tick / 10).toFixed(1) + 's' + (clash ? ` · 角力 ${clash.round}/5` : '');
      const log = $('wzRpLog');
      if (seeking) log.innerHTML = '';
      if (seeking || replaySeeking || !events) return;
      for (const e of events) {
        // 导播层已把引擎的 who 规范化为 side：hit 的 side 是出手者（文本用出手者名字），
        // interrupt 的 side 是吟唱被打断的一方，blocked 的 side 是挡下的一方。
        const seat = e.type === 'blocked' ? e.targetSeat : e.actorSeat || e.targetSeat;
        const who = seat
          ? seatName(seat, display, shownNames, names)
          : (e.side === 'right' ? names.right : names.left);
        const name = WizardRender.SPELL_NAME[e.spell] || e.spell || '';
        const text = e.type === 'hit' ? `${who} 的${name}命中 -${e.damage}`
          : e.type === 'interrupt' ? `${who} 的${name}被打断`
            : e.type === 'blocked' ? `${who} 挡下了${name}`
              : e.type === 'clashEnd' ? (e.reason === 'tie' ? '光束对撞：两败俱伤' : `${who} 在对撞角力中取胜`)
                : null;
        const eventTick = (e.stepTick === undefined ? e.tick : e.stepTick) + 1;
        if (text) log.insertAdjacentHTML('afterbegin', `<div>${(eventTick / 10).toFixed(1)}s · ${esc(text)}</div>`);
      }
      while (log.children.length > 40) log.lastChild.remove();
      // 窄屏：画布下方只保留最新一条字幕（画内 HUD 在宽屏时已显示同样内容）。
      if (!sampledCaptions) for (const e of events) {
        const cap = captionTextFor(e, shownNames || names);
        if (cap) $('wzRpCaption').textContent = cap;
      }
    },
    onEnd({ over, integrityOk, display, names: shownNames }) {
      if (generation !== replayGeneration) return;
      const winnerName = seatName(over.winner, display, shownNames, names);
      $('wzRpResult').innerHTML = `结果：<b>${esc(over.winner === 'draw' ? '平局' : winnerName + ' 获胜')}</b> · 回放校验：${integrityOk ? '✅ 与记录一致' : '⚠️ 与记录不一致'}`;
      setReplayPlayLabel(false);
    },
    onError() {
      if (!active()) return;
      preparing = false;
      replayPreparationError('画面准备失败，可以重试回放。', () => {
        if (!active()) return;
        battleAudio?.unlock();
        showReplay(payload, names, openingSummary);
      });
    },
  });
  replayPlayer = player;
  replayPlayer.setNames(names);
}

function bindReplayControls() {
  if ($('wzPlayResume')) $('wzPlayResume').addEventListener('click', () => {
    if (!liveReady) return;
    battleAudio?.unlock();
    held.clear();
    live.setDir(null);
    live.play();
    void battleAudio?.startMusic?.();
    $('wzPlayResume').hidden = true;
    $('wzPlayStatus').textContent = '对局中…';
    $('wzPlayCanvas').focus({ preventScroll: true });
  });
  $('wzRpPlay').addEventListener('click', () => {
    if (!replayReady) return;
    if (!replayPlayer.playing()) battleAudio?.unlock();
    replayPlayer.toggle();
    setReplayPlayLabel(replayPlayer.playing());
    if (replayPlayer.playing()) void battleAudio?.startMusic?.();
  });
  $('wzRpStep').addEventListener('click', () => {
    if (!replayReady) return;
    replayPlayer.stepFrame();
    setReplayPlayLabel(false);
  });
  document.querySelectorAll('[data-wz-speed]').forEach((b) => b.addEventListener('click', () => {
    if (!replayReady) return;
    const v = b.dataset.wzSpeed;
    replayPlayer.setSpeed(v === 'smart' ? 'smart' : Number(v));
    selectReplaySpeedButton(v);
  }));
  $('wzRpProgress').addEventListener('input', (e) => {
    seekReplay(+e.target.value);
  });
  $('wzRpFull').addEventListener('click', () => toggleFullscreen($('wzReplayCanvas').closest('.wz-stage-wrap')));
  $('wzPlayFull').addEventListener('click', () => toggleFullscreen($('wzPlayCanvas').closest('.wz-stage-wrap')));
}

function bindBattleAudioControls() {
  if (!battleAudio?.supported()) return;
  const effects = document.querySelectorAll('[data-wz-audio]');
  const music = document.querySelectorAll('[data-wz-music]');
  function refresh() {
    const effectsOn = battleAudio.enabled();
    for (const button of effects) {
      button.setAttribute('aria-pressed', String(effectsOn));
      button.textContent = effectsOn ? '音效开' : '音效关';
    }
    const musicOn = battleAudio.musicEnabled();
    for (const button of music) {
      button.setAttribute('aria-pressed', String(musicOn));
      button.textContent = musicOn ? 'BGM开' : 'BGM关';
    }
  }
  refresh();
  for (const button of [...effects, ...music]) button.hidden = false;
  for (const button of effects) {
    button.addEventListener('click', () => {
      battleAudio.setEnabled(!battleAudio.enabled());
      if (battleAudio.enabled()) battleAudio.unlock();
      refresh();
    });
  }
  for (const button of music) {
    button.addEventListener('click', () => {
      battleAudio.setMusicEnabled(!battleAudio.musicEnabled());
      if (battleAudio.musicEnabled() && (liveReady || replayReady)) void battleAudio.startMusic();
      refresh();
    });
  }
}

// ============================================================
// 天梯 / 我的巫师
// ============================================================
function renderQuickStart() {
  const el = $('wzQuickStart');
  if (!el) return;
  const p = myPlayer('wizard');
  el.innerHTML = p
    ? `<a class="wz-guide-link" href="#mybot">我的巫师：${esc(p.name)} · ${esc(p.rank)}（${p.rp} 分）→</a>`
    : '<button class="primary" id="wzCreateBtn">创建我的巫师</button>';
  const btn = $('wzCreateBtn');
  if (btn) btn.addEventListener('click', openWizardCreate);
}

async function loadLeaderboard() {
  const r = await apiFetch('GET', '/api/games/wizard/leaderboard');
  if (!r.ok) return toast(r.error || '榜单加载失败');
  // 榜单有短缓存；本人刚改完外观时，用refreshMe得到的新头像覆盖自己的那一行。
  const mine = myPlayer('wizard');
  const rows = r.leaderboard.map((row) => mine && row.wizardId === mine.id ? { ...row, avatar: mine.avatar } : row);
  renderLeaderboardRows($('wzLeaderboardBody'), rows, {
    idField: 'wizardId', emptyText: '还没有巫师上榜',
    onDetail: (id) => {
      const mine = myPlayer('wizard');
      if (mine && mine.id === id) { showWzTab('wzmybot'); }
      else wzGoDetail(id);
    },
  });
}

function wizardAppearanceHtml(appearance, name) {
  return `<img class="wz-public-sprite" src="${SPRITES}${WizardAppearancePresets.filename(appearance?.preset)}" alt="${esc(name)}立绘" />`;
}

function publicBattleHtml(b) {
  const result = resultLabel(b.result || b.winner);
  return `<div class="match-row wz-public-match"><span class="chip">${result}</span><div class="grow"><b>vs ${esc(b.opponentName || b.challenger || b.challenged || '对手')}</b><div class="vmeta">${b.playedAt ? new Date(b.playedAt * 1000).toLocaleString() : ''} · ${esc(b.reason || '')}</div></div>${b.matchUrlId ? `<button class="mini" data-wz-public-replay="${esc(b.matchUrlId)}">观看回放</button>` : ''}</div>`;
}

async function showPublicWizard(id) {
  wizardDetailContext = null;
  showWzTab('wzpublic');
  const box = $('wzPublicBody'); if (!box) return;
  box.innerHTML = loadingHtml();
  let info, matches, appearance, spells;
  try {
    [info, matches, appearance, spells] = await Promise.all([
      apiFetch('GET', `/api/games/wizard/players/${id}/public`),
      apiFetch('GET', `/api/games/wizard/players/${id}/matches/public`),
      getAppearance(id),
      apiFetch('GET', `/api/games/wizard/players/${id}/spells`),
    ]);
  } catch (err) {
    box.innerHTML = '<div class="muted-center">公开巫师详情加载失败，请稍后重试。</div>';
    return;
  }
  if (!info.ok) { box.innerHTML = `<div class="muted-center">${esc(info.error || '巫师不存在')}</div>`; return; }
  const b = info.wizard || info.player || info;
  const battles = matches.ok ? matches.battles || [] : [];
  box.innerHTML = `<div class="wz-public-head"><div class="wz-public-portrait">${wizardAppearanceHtml(appearance, b.name)}${wizardGuardianHtml(spells)}</div><div><h2>${esc(b.name)}</h2><p class="muted">主人 ${esc(b.ownerNickname || '—')} · ${esc(b.rank || '未定级')} · ${b.rp || 0} 分</p><p class="muted">${b.wins || 0} 胜 / ${b.losses || 0} 负 / ${b.draws || 0} 平</p></div><button class="mini" id="wzPublicBack">← 返回天梯榜</button></div><div class="detail-grid"><div class="card"><h3>本命三咒</h3><div class="wz-spells">${spells.ok ? spellChips(spells.spells) : '<span class="muted">暂无公开咒语</span>'}</div><p class="muted">守护兽：${spells.ok ? esc(spells.guardianName) : '—'}</p></div><div class="card"><h3>最近对战</h3><div id="wzPublicMatches">${battles.length ? battles.map(publicBattleHtml).join('') : '<div class="muted-center">还没有正式对战记录。</div>'}</div></div></div>`;
  $('wzPublicBack').addEventListener('click', () => showWzTab('wzleaderboard'));
  box.querySelectorAll('[data-wz-public-replay]').forEach((btn) => btn.addEventListener('click', () => openReplay(btn.dataset.wzPublicReplay)));
}

function spellChips(view, guardianName = '') {
  return view.map((s) => {
    const label = s.id === 'guardian' && guardianName ? `${s.name}·${guardianName}` : s.name;
    return `<span class="wz-spell wz-spell-l${s.level}" title="${esc(s.id)}">${esc(s.level)}级 · ${esc(label)}</span>`;
  }).join('');
}
const resultLabel = (r) => (r === 'win' ? '胜' : r === 'loss' ? '负' : '平');

function wzGoDetail(id) {
  const mine = myPlayer('wizard');
  if (id != null && (!mine || mine.id !== +id)) return showPublicWizard(id);
  skipNextWizardDetailTabRender = true;
  showWzTab('wzdetail');
  showWizardDetail();
}

async function renderWizardList() {
  const el = $('wzMyBody');
  if (!el) return;
  const p = myPlayer('wizard');
  if (!p) {
    el.innerHTML = `<div class="empty-hero wz-empty-hero"><div class="wz-empty-mark">✦</div><h2>还没有巫师</h2>
      <p>创建巫师时先选昵称和外观，系统会从一级、二级、三级各随机抽一个本命咒。</p>
      <button class="primary" id="wzCreateBtn2">创建我的巫师 →</button></div>`;
    $('wzCreateBtn2').addEventListener('click', openWizardCreate);
    return;
  }
  el.innerHTML = loadingHtml();
  try {
    const me = await apiFetch('GET', '/api/games/wizard/me');
    if (!me.ok) { el.innerHTML = `<div class="muted-center">${esc(me.error || '巫师信息读取失败')}</div>`; return; }
    const b = me.wizard || me.player || me;
    const empty = b.status === 'empty';
    el.innerHTML = `<div class="bot-card">
    <div class="av wz-list-portrait">${avatarHtml(b.avatar)}</div>
    <div class="grow">
      <h2>${esc(b.name)} ${empty ? '<span class="chip empty">空脚本</span>' : '<span class="chip active">可对战</span>'} <span class="chip ver">v${b.currentVersion}</span></h2>
      <div class="stat-row"><span>${esc(b.rank)} · 段位分 ${b.rp || 0} · 天梯排名 ${b.rankPosition ? '#' + b.rankPosition : '—'}</span></div>
      ${empty ? '<div class="warn-box" style="margin-top:10px">脚本为空，巫师尚不能对战 —— 进入详情，复制 Prompt 交给 Agent 提交首个版本。</div>' : ''}
    </div>
    <div class="actions"><button class="primary" id="wzGoDetail">详情</button></div>
    </div>`;
    $('wzGoDetail').addEventListener('click', () => wzGoDetail());
    updateWatchBtn();
  } catch (err) {
    el.innerHTML = '<div class="muted-center">巫师列表加载失败，请稍后重试。</div>';
  }
}

let wizardDetailContext = null;
let skipNextWizardListTabRender = false;
let skipNextWizardDetailTabRender = false;
let skipNextWizardAuthListRender = false;

function wizardMatchHtml(b) {
  const result = resultLabel(b.result || b.winner);
  return `<div class="match-row wz-detail-match"><span class="chip">${result}</span><span class="m-av">${avatarHtml(b.opponentAvatar)}</span><div class="grow"><b>vs ${esc(b.opponentName || '对手')}</b><div class="vmeta">${b.playedAt ? new Date(b.playedAt * 1000).toLocaleString() : ''} · ${esc(b.reason || '')}${b.scored ? '' : ' · 练习赛'}</div></div>${b.matchUrlId ? `<button class="mini" data-wz-replay="${esc(b.matchUrlId)}">观看回放</button>` : ''}</div>`;
}

function wizardBattleSummaryHtml(p) {
  const empty = p.status === 'empty';
  return `<div class="card wz-battle-summary">
    <h3>概览</h3>
    <div class="ov-row"><span>段位</span><b>${esc(p.rank || '未定级')}</b></div>
    <div class="ov-row"><span>段位分</span><b>${p.rp || 0}</b></div>
    <div class="ov-row"><span>当前排名</span><b>#${p.rankPosition || '—'}</b></div>
    <div class="ov-row"><span>胜率</span><b>${p.winRate == null ? '—' : p.winRate + '%'}</b></div>
    <div class="ov-row"><span>战绩</span><b>${p.wins || 0}-${p.losses || 0}-${p.draws || 0}</b></div>
    <div class="ov-row"><span>当前版本</span><b>v${p.currentVersion || 1}${empty ? '（空脚本）' : ''}</b></div>
    <div class="ov-row"><span>状态</span>${empty ? '<span class="chip empty">待提交脚本</span>' : '<span class="chip active">可对战</span>'}</div>
  </div>`;
}

function wizardGuardianHtml(sp) {
  const hasGuardianSpell = Array.isArray(sp.spells) && sp.spells.some((s) => s.id === 'guardian');
  if (!hasGuardianSpell || !sp.guardian) return '';
  return `<img class="wz-hero-guardian" src="${SPRITES}guardian-handpainted-${encodeURIComponent(sp.guardian)}.png" alt="${esc(sp.guardianName || '守护兽')}" title="${esc(sp.guardianName || '守护兽')}" />`;
}

async function loadWizardDetailSubtab(kind, context = wizardDetailContext) {
  const body = $('wzDetailSubBody');
  if (!body || !context || context !== wizardDetailContext) return;
  context.activeSubtab = kind;
  const requestToken = ++context.subtabToken;
  body.innerHTML = loadingHtml();
  if (kind === 'versions') {
    let r;
    try { r = await apiFetch('GET', '/api/games/wizard/me/versions'); }
    catch (err) { if (context === wizardDetailContext && context.activeSubtab === kind && context.subtabToken === requestToken) body.innerHTML = '<div class="muted-center">版本加载失败，请稍后重试。</div>'; return; }
    if (context !== wizardDetailContext || context.activeSubtab !== kind || context.subtabToken !== requestToken) return;
    if (!r.ok) { body.innerHTML = `<div class="muted-center">${esc(r.error || '版本读取失败')}</div>`; return; }
    renderVersionList(body, r.versions || [], '/api/games/wizard/me/version');
    return;
  }
  let r;
  try { r = context.matches || await apiFetch('GET', '/api/games/wizard/me/matches?limit=20'); }
  catch (err) { if (context === wizardDetailContext && context.activeSubtab === kind && context.subtabToken === requestToken) body.innerHTML = '<div class="muted-center">对战记录加载失败，请稍后重试。</div>'; return; }
  if (context !== wizardDetailContext || context.activeSubtab !== kind || context.subtabToken !== requestToken) return;
  if (!r.ok) { body.innerHTML = `<div class="muted-center">${esc(r.error || '对战记录读取失败')}</div>`; return; }
  const battles = r.battles || [];
  body.innerHTML = battles.length ? battles.map(wizardMatchHtml).join('') : '<div class="muted-center">还没有正式对战记录。</div>';
  body.querySelectorAll('[data-wz-replay]').forEach((btn) => btn.addEventListener('click', () => openReplay(btn.dataset.wzReplay)));
}

async function showWizardDetail() {
  const box = $('wzDetailBody');
  if (!box) return;
  const p = myPlayer('wizard');
  if (!p) { showWzTab('wzmybot'); return; }
  const context = { playerId: p.id, subtabToken: 0, activeSubtab: 'versions', matches: null };
  wizardDetailContext = context;
  box.innerHTML = loadingHtml();
  const results = await Promise.allSettled([
    apiFetch('GET', '/api/games/wizard/me'),
    apiFetch('GET', '/api/games/wizard/players/' + p.id + '/spells'),
    getAppearance(p.id),
    apiFetch('GET', '/api/games/wizard/me/matches?limit=20'),
  ]);
  if (wizardDetailContext !== context) return;
  const [meResult, spellsResult, appearanceResult, matchesResult] = results;
  const me = meResult.status === 'fulfilled' ? meResult.value : { ok: false, error: '巫师信息读取失败' };
  const spells = spellsResult.status === 'fulfilled' ? spellsResult.value : { ok: false, error: '本命咒语读取失败' };
  const appearance = appearanceResult.status === 'fulfilled'
    ? appearanceResult.value
    : { kind: 'preset', preset: 1, error: '外观读取失败' };
  const matches = matchesResult.status === 'fulfilled' ? matchesResult.value : { ok: false, error: '对局记录读取失败' };
  context.matches = matches;
  if (spells.ok && myPlayer('wizard')?.id === p.id) {
    knownPracticeLoadout = { playerId: p.id, spells: spells.spells.map(spell => spell.id) };
    syncSpellPreview();
  }
  if (!me.ok) { box.innerHTML = `<div class="muted-center">${esc(me.error || '巫师信息读取失败')}</div>`; return; }
    const b = me.wizard || me.player || me;
    const sp = spells.ok ? spells : { spells: [], guardianName: '—' };
    const empty = b.status === 'empty';
    const hasGuardianSpell = sp.spells.some((s) => s.id === 'guardian');
    const guardianName = hasGuardianSpell ? sp.guardianName : '';
    box.innerHTML = `
    <section class="wz-wizard-hero wz-wizard-profile">
      <div class="wz-hero-portrait">${wizardAppearanceHtml(appearance, b.name)}${wizardGuardianHtml(sp)}</div>
      <div class="wz-hero-copy"><div class="muted">我的巫师</div><h2>${esc(b.name)}</h2><div class="wz-hero-spells">${sp.spells.length ? spellChips(sp.spells, guardianName) : '<span class="muted">暂无咒语</span>'}</div>${appearance.error ? `<div class="wz-hero-meta"><span class="wz-hero-error">${esc(appearance.error)}，已显示默认预览。</span></div>` : ''}</div>
      <button class="mini" id="wzBackToList">← 返回我的巫师</button>
    </section>
    <div class="detail-grid wz-management-grid">
      ${wizardBattleSummaryHtml(b)}
      ${accessCardHtml({ noun: '巫师', guidePath: '/games/wizard/agent-guide', maskedKey: b.maskedKey })}
    </div>
    <div class="subtabs"><button class="subtab active" data-wz-detail-tab="versions">版本</button><button class="subtab" data-wz-detail-tab="matches">对战记录</button></div>
    <div id="wzDetailSubBody"></div>`;
    $('wzBackToList').addEventListener('click', () => { showWzTab('wzmybot'); });
    bindAccessCard(box, { promptUrl: '/api/games/wizard/me/prompt', rotateUrl: '/api/games/wizard/me/rotate-key', onRotated: showWizardDetail });
    box.querySelectorAll('[data-wz-detail-tab]').forEach((tab) => tab.addEventListener('click', () => {
      box.querySelectorAll('[data-wz-detail-tab]').forEach((x) => x.classList.toggle('active', x === tab));
      loadWizardDetailSubtab(tab.dataset.wzDetailTab, context);
    }));
  loadWizardDetailSubtab('versions', context);
  updateWatchBtn();
}

function onShow() { renderQuickStart(); updateWatchBtn(); }
function onAuthChange() {
  renderQuickStart();
  updateWatchBtn();
  syncSpellPreview();
  if (skipNextWizardAuthListRender) { skipNextWizardAuthListRender = false; return; }
  const tab = document.getElementById('wztab-wzmybot');
  if (tab && tab.classList.contains('active')) renderWizardList();
}
function showMine() { showWzTab('wzmybot'); }

globalThis.addEventListener?.('pagehide', (event) => {
  closeLive();
  closeReplay();
  battleAudio?.close?.();
  // A page kept in the back/forward cache retains any abandoned decode's reservation.
  if (frameResources && !event.persisted) {
    frameResources.pool.destroy();
    frameResources.transport.destroy();
    frameResources = null;
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    battleAudio?.stopMusic?.();
  } else if ((liveReady && live.playing()) || (replayReady && replayPlayer.playing())) {
    void battleAudio?.startMusic?.();
  }
});

bindReplayControls();
bindBattleAudioControls();
$('wzSpellBar')?.addEventListener('click', (event) => {
  const spell = event.target.closest('[data-wz-spell]')?.dataset.wzSpell;
  if (spell && liveReady && live.playing()) live.cast(spell);
});
syncSpellPreview();
$('wzStartBtn').addEventListener('click', startPlaying);
$('wzWatchBtn').addEventListener('click', watchMyScript);
loadOpponents();
renderQuickStart();
updateWatchBtn();

Platform.registerGame({
  id: 'wizard',
  init() { renderQuickStart(); updateWatchBtn(); },
  onShow,
  showTab: showWzTab,
  showMine,
  onAuthChange,
});
})();

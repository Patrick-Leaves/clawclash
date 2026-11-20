'use strict';
// 巫师对决 · 前端插件（MPA）
// 面板标记在同目录 panel.html，由服务器内联进 /g/wizard 后再加载本文件。
// IIFE 隔离 JS；document 级选择属性一律加 wz 前缀。
// 依赖先加载的 /wizard-engine.js（WizardEngine / WizardSpellbook / WizardTrainingBots）与 render.js（WizardRender）。
(() => {
const DEMO_SPELLS = ['stun', 'fireball', 'shield', 'petrify', 'shatter', 'blast'];

let live = null;
let liveSpells = [];
let replayPlayer = null;
let replaySeeking = false;
let liveGeneration = 0;
let liveRequestGeneration = 0;
let replayGeneration = 0;
let replayRequestGeneration = 0;
let replayContext = null;
let liveArtStyle = null;
let liveArtSummary = '';
let frameResources = null;

function streamedAssetOptions() {
  if (!globalThis.WizardResourceIndex || !globalThis.WizardBoundedTransport || !globalThis.WizardFrameResidency) return undefined;
  if (!frameResources) {
    const transport = globalThis.WizardBoundedTransport.createTransport();
    const pool = globalThis.WizardFrameResidency.createPool({ loadImage: transport.loadImage });
    frameResources = { pool, transport };
  }
  return frameResources;
}

function selectedArtStyle(id) {
  return $(id)?.value === 'handpainted' ? 'handpainted' : 'pixel';
}
function runtimeQuality(value) { return value === 'low' ? 'low' : 'high'; }

function artStyleName(style) {
  return style === 'handpainted' ? '手绘样例' : '像素版';
}
function artSummary(style, selection) {
  const name = artStyleName(style);
  if (!selection) return name + ' · 正在准备画面…';
  if (style !== 'handpainted') return name;
  const status = selection.handpainted || { loaded: [], fallback: [] };
  if (!status.loaded.length && !status.fallback.length) return name + ' · 本局沿用原有外观';
  return `${name} · ${status.loaded.length}组手绘${status.fallback.length ? `，${status.fallback.length}组回退` : ''}`;
}
function updateLiveArtStatus() {
  const status = $('wzPlayArtStatus');
  if (!status) return;
  const next = selectedArtStyle('wzPlayArtStyle');
  status.textContent = liveArtStyle ? '当前' + liveArtSummary : '';
  if (next !== liveArtStyle) status.textContent += `${liveArtStyle ? ' · ' : ''}下局使用${artStyleName(next)}`;
}

// 巫师创建专用弹窗：昵称与 2:3 外观在同一张卡片中确认，服务端一次性创建并锁定。
function openWizardCreate() {
  const name = $('wzAppearanceName');
  const wrap = $('wzAppearanceNameWrap');
  if (!name || !wrap) return toast('创建面板加载失败，请刷新页面');
  wrap.classList.remove('hidden');
  name.value = '';
  $('wzAppearanceNameError').textContent = '';
  const open = WizardPixelate.open({
    appearance: { kind: 'preset', preset: 1 },
    submit: async (_url, body) => {
      const wizardName = name.value.trim();
      if (!wizardName) return { ok: false, error: '请填写巫师名称' };
      const chk = await apiFetch('GET', '/api/games/wizard/name-check?name=' + encodeURIComponent(wizardName));
      if (!chk.ok || !chk.available) return { ok: false, error: chk.error || '该名称已被其他巫师占用，换一个吧' };
      const appearance = body.preset
        ? { kind: 'preset', preset: body.preset }
        : { kind: 'upload', spriteDataUrl: body.spriteDataUrl, avatarDataUrl: body.avatarDataUrl };
      return apiFetch('POST', '/api/games/wizard/create', { name: wizardName, appearance });
    },
    async onSaved() {
      wrap.classList.add('hidden');
      skipNextWizardAuthListRender = true;
      try {
        await refreshMe();
      } finally {
        // refreshMe 网络失败时不会触发 onAuthChange，不能把跳过标记留给下一次无关刷新。
        skipNextWizardAuthListRender = false;
      }
      skipNextWizardListTabRender = true;
      showWzTab('wzmybot');
      renderWizardList();
      renderQuickStart();
      toast('巫师已创建，外观已锁定');
    },
  });
  if (!open) return;
  // 预设 1 仅作为视觉预览，必须再次点选预设或生成上传预览后才可确认。
  $('wzAppearanceConfirm').disabled = true;
  $('wzAppearanceSummary').textContent = '请先点选一个预设，或上传图片生成预览。';
  const onName = () => {
    const err = $('wzAppearanceNameError');
    err.textContent = name.value.trim() ? '' : '请填写巫师名称';
    const selected = document.querySelector('#wzAppearancePresets [aria-pressed="true"]') || $('wzUploadEditor').classList.contains('hidden') === false;
    $('wzAppearanceConfirm').disabled = !name.value.trim() || !selected;
  };
  name.oninput = onName;
  document.querySelectorAll('#wzAppearancePresets [data-wz-preset]').forEach((b) => b.addEventListener('click', onName));
  if ($('wzAppearanceFile')) $('wzAppearanceFile').onchange = () => setTimeout(onName, 0);
  name.focus();
}
async function getAppearance(id) {
  const result = await apiFetch('GET', '/api/games/wizard/players/' + id + '/appearance');
  return result.ok ? result : { kind: 'preset', preset: 1 };
}
async function openAppearance() {
  const p = myPlayer('wizard');
  if (!p) return toast('先创建巫师');
  toast('巫师创建后外观不能更换');
}

const { show: showWizardPanel } = makeTabs({
  panelClass: 'wz-panel', panelPrefix: 'wztab-',
  onTab: {
    wzleaderboard: loadLeaderboard,
    wzmybot: () => { if (skipNextWizardListTabRender) { skipNextWizardListTabRender = false; return; } renderWizardList(); },
    wzdetail: () => { if (skipNextWizardDetailTabRender) { skipNextWizardDetailTabRender = false; return; } showWizardDetail(); },
    wzplay: () => { loadOpponents(); updateWatchBtn(); },
  },
});

function closeReplay() {
  ++replayGeneration;
  if (replayPlayer) {
    replayPlayer.destroy();
    replayPlayer = null;
    frameResources?.pool.trim();
  }
  replayContext = null;
}

function closeLive() {
  ++liveGeneration;
  held.clear();
  if (live) {
    live.destroy();
    live = null;
    frameResources?.pool.trim();
  }
  liveArtStyle = null;
  liveArtSummary = '';
  if ($('wzPlayResume')) $('wzPlayResume').hidden = true;
  updateLiveArtStatus();
}

function showWzTab(name) {
  ++replayRequestGeneration;
  if (name !== 'wzplay') {
    ++liveRequestGeneration;
    held.clear();
    if (live && frameResources) {
      closeLive();
      $('wzPlayStatus').textContent = '选择对手，开始新一局。';
    } else if (live) { live.setDir(null); live.pause(); }
  }
  if (name !== 'wzreplay') closeReplay();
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
  btn.disabled = !p || !p.currentVersion;
  btn.title = !p ? '先创建巫师' : !p.currentVersion ? '先发布一版脚本（通过烟雾测试）' : '';
}

function setHpBar(barId, textId, hp) {
  const bar = $(barId), text = $(textId);
  if (!bar || !text) return;
  bar.style.width = Math.max(0, Math.min(100, hp)) + '%';
  text.textContent = hp;
}

function renderSpellBar(spells) {
  const el = $('wzSpellBar');
  if (!el) return;
  const book = WizardSpellbook.book(WizardSpellbook.LATEST);
  el.innerHTML = (spells || []).map((s, i) => {
    const ready = s.cooldown <= 0;
    return `<button class="wz-spellbtn wz-spell-l${s.level}${ready ? '' : ' wz-cooling'}" data-wz-spell="${esc(s.id)}">
      <em>${i + 1}</em>${esc((book[s.id] && book[s.id].name) || s.name)}<small>${ready ? '就绪' : s.cooldown.toFixed(1) + 's'}</small></button>`;
  }).join('');
  el.querySelectorAll('[data-wz-spell]').forEach((b) => b.addEventListener('click', () => live && live.cast(b.dataset.wzSpell)));
}
function renderSpellLegend(spells) {
  const el = $('wzSpellLegend'); if (!el) return;
  const book = WizardSpellbook.book(WizardSpellbook.LATEST);
  const ids = spells || DEMO_SPELLS;
  el.innerHTML = ids.map((id, i) => `<span><b>${i + 1}</b> · ${esc(book[id]?.name || id)}</span>`).join('');
}

const KEY_DIRS = {
  ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  w: [0, 1], s: [0, -1], a: [-1, 0], d: [1, 0],
};
const held = new Set();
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
  if (exitPseudoFullOnEscape(e)) return;
  if (!live) return;
  if (!$('wztab-wzplay').classList.contains('active')) return;
  if (document.getElementById('wzAppearanceModal') && !document.getElementById('wzAppearanceModal').classList.contains('hidden')) return;
  if (e.target && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName)) return;
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) e.preventDefault();
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (KEY_DIRS[k]) { held.add(k); live.setDir(currentDir()); return; }
  if (/^[1-6]$/.test(k)) {
    const s = liveSpells[+k - 1];
    if (s) live.cast(s.id);
  }
});
document.addEventListener('keyup', (e) => {
  if (!live) return;
  if (!$('wztab-wzplay').classList.contains('active')) return;
  if (document.getElementById('wzAppearanceModal') && !document.getElementById('wzAppearanceModal').classList.contains('hidden')) return;
  if (e.target && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName)) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (KEY_DIRS[k]) { held.delete(k); live.setDir(currentDir()); }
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
  if (!replayPlayer) return;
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
    if (!replayPlayer) return;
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

async function startPlaying() {
  const sel = $('wzOppSel');
  const def = WizardTrainingBots.TRAINING.find((t) => t.id === (sel && sel.value));
  if (!def) return toast('请选择对手');
  ++replayRequestGeneration;
  closeReplay();
  const generation = ++liveGeneration;
  const request = ++liveRequestGeneration;
  const artStyle = selectedArtStyle('wzPlayArtStyle');
  if (live) {
    live.destroy();
    live = null;
    frameResources?.pool.trim();
  }
  held.clear();
  let spells = DEMO_SPELLS;
  let myName = '演示巫师';
  let myAppearance = { kind: 'preset', preset: 1 };
  const p = myPlayer('wizard');
  if (p) {
    const sp = await apiFetch('GET', '/api/games/wizard/players/' + p.id + '/spells');
    myAppearance = await getAppearance(p.id);
    if (sp.ok) { spells = sp.spells.map((x) => x.id); myName = p.name; myAppearance.guardian = sp.guardian; }
  }
  if (generation !== liveGeneration || request !== liveRequestGeneration) return;
  $('wzPlayStatus').textContent = '正在准备画面…';
  liveArtStyle = artStyle;
  liveArtSummary = artSummary(artStyle);
  updateLiveArtStatus();
  $('wzPlayCanvas').classList.toggle('wz-handpainted', artStyle === 'handpainted');
  if ($('wzPlayResume')) $('wzPlayResume').hidden = true;
  const assetOptions = streamedAssetOptions();
  let sampledCaptions = false;
  let resourcePending = !!assetOptions;
  liveSpells = spells.map((id) => ({ id }));
  renderSpellLegend(spells);
  live = WizardRender.createLive($('wzPlayCanvas'), { bot: def, mySpells: spells, myName, botName: def.name, artStyle,
    names: { left: myName, right: def.name },
    appearances: { a: myAppearance, b: { kind: 'preset', preset: 2 } } }, {
    artStyle, assetOptions,
    onResourceState({ pending, selection, error }) {
      if (generation !== liveGeneration) return;
      resourcePending = pending;
      if (pending) $('wzPlayStatus').textContent = '正在准备画面…';
      else if (!error && selection) {
        liveArtSummary = artSummary(artStyle, selection);
        updateLiveArtStatus();
      }
    },
    onAssets(selection) {
      if (generation !== liveGeneration) return;
      liveArtSummary = artSummary(artStyle, selection);
      updateLiveArtStatus();
    },
    onFrame(frame) {
      if (generation !== liveGeneration) return;
      sampledCaptions = true;
      showFrameCaption('wzPlayCaption', frame);
      const paused = frame.status === 'paused';
      if ($('wzPlayResume')) $('wzPlayResume').hidden = !paused;
      if (paused) {
        held.clear();
        $('wzPlayStatus').textContent = frame.pauseReason === 'stall'
          ? '画面停滞，已暂停。点击继续对局。' : '已暂停，点击继续对局。';
      }
    },
    onTick({ hp, over, view, events }) {
      if (generation !== liveGeneration) return;
      if (hp) { setHpBar('wzHpMe', 'wzHpMeText', hp.left); setHpBar('wzHpOpp', 'wzHpOppText', hp.right); }
      if (view) renderSpellBar(view.me.spells);
      if (!resourcePending && !over && view && (!live || typeof live.playing !== 'function' || live.playing())) $('wzPlayStatus').textContent = `对局中… ${view.game.time.toFixed(1)}s`;
      if (!sampledCaptions && Array.isArray(events)) {
        for (const ev of events) {
          const text = captionTextFor(ev, { left: myName, right: def.name });
          if (text) $('wzPlayCaption').textContent = text;
        }
      }
    },
    onEnd({ over }) {
      if (generation !== liveGeneration) return;
      const label = over.winner === 'a' ? '你赢了！' : over.winner === 'b' ? '你输了' : '平局';
      $('wzPlayStatus').textContent = `${label}（${over.reason === 'ko' ? '击倒' : over.reason === 'time' ? '时间到' : '判定'}）`;
      $('wzPlayCaption').textContent = '';
      held.clear();
    },
    onError() {
      if (generation !== liveGeneration) return;
      $('wzPlayStatus').textContent = '画面准备失败，请重新开始对局。';
      liveArtSummary = artStyleName(artStyle) + ' · 准备失败';
      updateLiveArtStatus();
    },
  });
  // 画质初值由播放器决定（窄屏自动低画质）；勾选框只同步显示当前档位，
  // 只有用户主动改动时才调用 setQuality，避免覆盖移动端的自动低画质。
  const liveQuality = live && typeof live.quality === 'function' ? live.quality() : null;
  if (liveQuality && $('wzPlayLow')) $('wzPlayLow').checked = liveQuality === 'low';
  live.play();
  // 点击开始后焦点原本留在按钮上，会被输入保护拦住；把焦点交给舞台接收试玩按键。
  const playCanvas = $('wzPlayCanvas');
  playCanvas.tabIndex = 0;
  playCanvas.focus({ preventScroll: true });
  // 浏览器会在异步 click 处理器结束时把焦点恢复到触发按钮；再排到下一轮任务，
  // 确保真实点击后方向键/数字键仍由舞台接收。
  setTimeout(() => {
    if (generation === liveGeneration && request === liveRequestGeneration && live && playCanvas) playCanvas.focus({ preventScroll: true });
  }, 0);
}

// 观战：让服务器用我已发布的脚本打一名训练对手，然后当回放看
async function watchMyScript() {
  const sel = $('wzOppSel');
  const training = sel && sel.value;
  if (!training) return toast('请选择对手');
  const p = myPlayer('wizard');
  if (!p) return toast('先创建巫师');
  const request = ++replayRequestGeneration;
  $('wzWatchBtn').disabled = true;
  const r = await apiFetch('POST', '/api/games/wizard/play', { training });
  $('wzWatchBtn').disabled = false;
  if (request !== replayRequestGeneration) return;
  if (!r.ok) return toast(r.error || '观战执行失败');
  showReplay(r.replay, { left: p.name, right: r.training.name });
  $('wzRpResult').textContent = `观战：${r.result === 'win' ? '你的脚本获胜' : r.result === 'loss' ? '对手获胜' : '平局'}（${r.reason === 'ko' ? '击倒' : r.reason === 'time' ? '时间到' : '判定'}）`;
}

// ============================================================
// 回放
// ============================================================
async function openReplay(urlId) {
  const request = ++replayRequestGeneration;
  const md = await apiFetch('GET', '/api/games/wizard/match/' + urlId);
  if (request !== replayRequestGeneration) return;
  if (!md.ok) return toast(md.error || '回放加载失败');
  if (!md.replayAvailable) return toast('这场对局没有可用的回放数据');
  showReplay(md.replay, { left: md.challengerName || '挑战者', right: md.challengedName || '被挑战者' });
}

function showReplay(payload, names, restore = null) {
  ++liveRequestGeneration;
  closeLive();
  const assetOptions = streamedAssetOptions();
  const preserveCanvas = !!(assetOptions && restore && replayPlayer);
  const generation = ++replayGeneration;
  if (replayPlayer) {
    replayPlayer.destroy({ preserveCanvas });
    replayPlayer = null;
    frameResources?.pool.trim();
  }
  showWzTab('wzreplay');
  replayContext = { payload, names, restore };
  const artStyle = selectedArtStyle('wzRpArtStyle');
  const replayCanvas = $('wzReplayCanvas');
  if (!preserveCanvas) replayCanvas.classList.toggle('wz-handpainted', artStyle === 'handpainted');
  if ($('wzRpArtStatus')) $('wzRpArtStatus').textContent = artSummary(artStyle);
  const prog = $('wzRpProgress');
  if (!preserveCanvas) {
    $('wzRpMeName').textContent = names.left;
    $('wzRpOppName').textContent = names.right;
    $('wzRpResult').textContent = '';
    $('wzRpLog').innerHTML = '';
    $('wzRpMarks').innerHTML = '';
    $('wzRpCaption').textContent = '';
    prog.value = '0';
    prog.max = '0';
    $('wzRpTime').textContent = '0.0s';
    document.querySelectorAll('[data-wz-speed]').forEach((b) => b.classList.toggle('active', b.dataset.wzSpeed === 'smart'));
  }
  let sampledCaptions = false;
  let pauseNotice = false;
  let keepReplayLog = preserveCanvas;
  let resourcePending = !!assetOptions;
  let artSelection = null;
  const initialPlayback = assetOptions && restore ? {
    snapshot: restore.playback,
    time: restore.time,
    speed: restore.speed,
    playing: restore.playing,
    quality: runtimeQuality(restore.quality),
    budgetTier: restore.budgetTier,
  } : undefined;
  const player = WizardRender.createReplay(replayCanvas, payload, {
    artStyle, assetOptions, initialPlayback,
    seatNames: { a: names.left, b: names.right },
    onResourceState({ pending, error }) {
      if (generation !== replayGeneration) return;
      resourcePending = pending;
      if (!error && $('wzRpArtStatus')) $('wzRpArtStatus').textContent = artSummary(artStyle, pending ? null : artSelection);
    },
    onAssets(selection) {
      if (generation !== replayGeneration) return;
      artSelection = selection;
      if (!resourcePending && $('wzRpArtStatus')) $('wzRpArtStatus').textContent = artSummary(artStyle, selection);
    },
    onFrame(frame) {
      if (generation !== replayGeneration) return;
      if (preserveCanvas && !sampledCaptions) replayCanvas.classList.toggle('wz-handpainted', artStyle === 'handpainted');
      sampledCaptions = true;
      showFrameCaption('wzRpCaption', frame);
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
    onTick({ tick, hp, clash, events, display, seeking, names: shownNames }) {
      if (generation !== replayGeneration) return;
      if (shownNames) { $('wzRpMeName').textContent = shownNames.left; $('wzRpOppName').textContent = shownNames.right; }
      if (hp) { setHpBar('wzRpHpLeft', 'wzRpHpLeftText', hp.left); setHpBar('wzRpHpRight', 'wzRpHpRightText', hp.right); }
      prog.value = String(tick);
      $('wzRpTime').textContent = (tick / 10).toFixed(1) + 's' + (clash ? ` · 角力 ${clash.round}/5` : '');
      const log = $('wzRpLog');
      if (seeking && frameResources && !keepReplayLog) log.innerHTML = '';
      keepReplayLog = false;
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
      if (generation !== replayGeneration) return;
      $('wzRpResult').textContent = '回放准备失败，请重新打开回放。';
      if ($('wzRpArtStatus')) $('wzRpArtStatus').textContent = artStyleName(artStyle) + ' · 准备失败';
      setReplayPlayLabel(false);
    },
  });
  replayPlayer = player;
  replayPlayer.setNames(names);
  const activateReplay = () => {
    if (generation !== replayGeneration || replayPlayer !== player) return;
    if (restore) {
      if (!initialPlayback) {
        replayPlayer.setSpeed(restore.speed);
        replayPlayer.setQuality(runtimeQuality(restore.quality));
        if (restore.playback && typeof replayPlayer.restorePlaybackSnapshot === 'function') replayPlayer.restorePlaybackSnapshot(restore.playback);
        else if (typeof replayPlayer.seekTime === 'function') replayPlayer.seekTime(restore.time);
        else replayPlayer.seek(Math.floor(restore.time / 100));
        if (restore.playing) replayPlayer.play();
        else replayPlayer.pause();
        setReplayPlayLabel(restore.playing);
      }
      if (restore.endedResult != null) $('wzRpResult').innerHTML = restore.endedResult;
      document.querySelectorAll('[data-wz-speed]').forEach((b) => b.classList.toggle('active', b.dataset.wzSpeed === String(restore.speed)));
    }
    replayContext.restore = null;
    prog.max = String(replayPlayer.endTick());
    renderReplayMarks(replayPlayer.marks(), replayPlayer.endTick());
    if ($('wzRpLow') && typeof replayPlayer.quality === 'function') $('wzRpLow').checked = replayPlayer.quality() === 'low';
  };
  if (replayPlayer.ready && typeof replayPlayer.ready.then === 'function') replayPlayer.ready.then(activateReplay);
  else activateReplay();
  setReplayPlayLabel(restore ? restore.playing : true);
  if (!restore) replayPlayer.play();
}

function changeReplayArtStyle() {
  if (!replayPlayer || !replayContext) return;
  const context = replayContext;
  const restore = context.restore || {
    endedResult: typeof replayPlayer.status === 'function' && replayPlayer.status() === 'ended' ? $('wzRpResult').innerHTML : null,
    playback: typeof replayPlayer.playbackSnapshot === 'function' ? replayPlayer.playbackSnapshot() : null,
    time: typeof replayPlayer.time === 'function' ? replayPlayer.time() : Number($('wzRpProgress').value) * 100,
    playing: replayPlayer.playing(),
    speed: typeof replayPlayer.speed === 'function' ? replayPlayer.speed() : 'smart',
    quality: typeof replayPlayer.quality === 'function' ? replayPlayer.quality() : 'high',
    budgetTier: replayPlayer.budgetTier?.(),
  };
  showReplay(context.payload, context.names, restore);
}

function bindReplayControls() {
  if ($('wzPlayArtStyle')) $('wzPlayArtStyle').addEventListener('change', updateLiveArtStatus);
  if ($('wzRpArtStyle')) $('wzRpArtStyle').addEventListener('change', changeReplayArtStyle);
  if ($('wzPlayResume')) $('wzPlayResume').addEventListener('click', () => {
    if (!live) return;
    held.clear();
    live.setDir(null);
    live.play();
    $('wzPlayResume').hidden = true;
    $('wzPlayStatus').textContent = '对局中…';
    $('wzPlayCanvas').focus({ preventScroll: true });
  });
  $('wzRpPlay').addEventListener('click', () => {
    if (!replayPlayer) return;
    replayPlayer.toggle();
    setReplayPlayLabel(replayPlayer.playing());
  });
  $('wzRpStep').addEventListener('click', () => {
    if (!replayPlayer) return;
    replayPlayer.stepFrame();
    setReplayPlayLabel(false);
  });
  document.querySelectorAll('[data-wz-speed]').forEach((b) => b.addEventListener('click', () => {
    if (!replayPlayer) return;
    const v = b.dataset.wzSpeed;
    replayPlayer.setSpeed(v === 'smart' ? 'smart' : Number(v));
    document.querySelectorAll('[data-wz-speed]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  $('wzRpProgress').addEventListener('input', (e) => {
    if (!replayPlayer) return;
    seekReplay(+e.target.value);
  });
  $('wzRpLow').addEventListener('change', (e) => {
    if (!replayPlayer) return;
    replayPlayer.setQuality(e.target.checked ? 'low' : 'high');
  });
  $('wzPlayLow').addEventListener('change', (e) => {
    if (!live || typeof live.setQuality !== 'function') return;
    live.setQuality(e.target.checked ? 'low' : 'high');
  });
  $('wzRpFull').addEventListener('click', () => toggleFullscreen($('wzReplayCanvas').closest('.wz-stage-wrap')));
  $('wzPlayFull').addEventListener('click', () => toggleFullscreen($('wzPlayCanvas').closest('.wz-stage-wrap')));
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

function wizardAppearanceHtml(appearance, id, name) {
  if (appearance && appearance.kind === 'upload' && appearance.spriteUrl)
    return `<img class="wz-public-sprite" src="${esc(appearance.spriteUrl)}" alt="${esc(name)}立绘" />`;
  const preset = appearance && appearance.preset || 1;
  return `<span class="wz-public-sprite wz-public-preset" style="background-image:url('${WizardPixelate.presetUrl(preset)}')" role="img" aria-label="${esc(name)}外观"></span>`;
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
  box.innerHTML = `<div class="wz-public-head"><div class="wz-public-portrait">${wizardAppearanceHtml(appearance, id, b.name)}</div><div><h2>${esc(b.name)}</h2><p class="muted">主人 ${esc(b.ownerNickname || '—')} · ${esc(b.rank || '未定级')} · ${b.rp || 0} 分</p><p class="muted">${b.wins || 0} 胜 / ${b.losses || 0} 负 / ${b.draws || 0} 平</p></div><button class="mini" id="wzPublicBack">← 返回天梯榜</button></div><div class="detail-grid"><div class="card"><h3>本命六咒</h3><div class="wz-spells">${spells.ok ? spellChips(spells.spells) : '<span class="muted">暂无公开咒语</span>'}</div><p class="muted">守护兽：${spells.ok ? esc(spells.guardianName) : '—'}</p></div><div class="card"><h3>最近对战</h3><div id="wzPublicMatches">${battles.length ? battles.map(publicBattleHtml).join('') : '<div class="muted-center">还没有正式对战记录。</div>'}</div></div></div>`;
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
      <p>创建巫师时一次完成昵称与外观选择，系统随后抽定你的六个本命咒。</p>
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
  return `<img class="wz-hero-guardian" src="/games/wizard/sprites/guardian-${encodeURIComponent(sp.guardian)}.png" alt="${esc(sp.guardianName || '守护兽')}" title="${esc(sp.guardianName || '守护兽')}" />`;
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
  if (!me.ok) { box.innerHTML = `<div class="muted-center">${esc(me.error || '巫师信息读取失败')}</div>`; return; }
    const b = me.wizard || me.player || me;
    const sp = spells.ok ? spells : { spells: [], guardianName: '—' };
    const empty = b.status === 'empty';
    const hasGuardianSpell = sp.spells.some((s) => s.id === 'guardian');
    const guardianName = hasGuardianSpell ? sp.guardianName : '';
    box.innerHTML = `
    <section class="wz-wizard-hero wz-wizard-profile">
      <div class="wz-hero-portrait">${wizardAppearanceHtml(appearance, b.id, b.name)}${wizardGuardianHtml(sp)}</div>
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
  if (skipNextWizardAuthListRender) { skipNextWizardAuthListRender = false; return; }
  const tab = document.getElementById('wztab-wzmybot');
  if (tab && tab.classList.contains('active')) renderWizardList();
}
function showMine() { showWzTab('wzmybot'); }

globalThis.addEventListener?.('pagehide', (event) => {
  ++liveRequestGeneration;
  ++replayRequestGeneration;
  closeLive();
  closeReplay();
  // A page kept in the back/forward cache retains any abandoned decode's reservation.
  if (frameResources && !event.persisted) {
    frameResources.pool.destroy();
    frameResources.transport.destroy();
    frameResources = null;
  }
});

bindReplayControls();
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

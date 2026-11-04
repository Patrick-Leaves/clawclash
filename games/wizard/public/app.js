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
      await refreshMe();
      await renderMy();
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

const { show: showWzTab } = makeTabs({
  panelClass: 'wz-panel', panelPrefix: 'wztab-',
  onTab: {
    wzleaderboard: loadLeaderboard,
    wzmybot: renderMy,
    wzplay: () => { loadOpponents(); updateWatchBtn(); },
  },
});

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
document.addEventListener('keydown', (e) => {
  if (!live) return;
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
  if (document.getElementById('wzAppearanceModal') && !document.getElementById('wzAppearanceModal').classList.contains('hidden')) return;
  if (e.target && /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName)) return;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (KEY_DIRS[k]) { held.delete(k); live.setDir(currentDir()); }
});

async function startPlaying() {
  const sel = $('wzOppSel');
  const def = WizardTrainingBots.TRAINING.find((t) => t.id === (sel && sel.value));
  if (!def) return toast('请选择对手');
  if (live) { live.destroy(); live = null; }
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
  $('wzPlayStatus').textContent = '对局中…';
  liveSpells = spells.map((id) => ({ id }));
  renderSpellLegend(spells);
  live = WizardRender.createLive($('wzPlayCanvas'), { bot: def, mySpells: spells, myName, botName: def.name,
    appearances: { a: myAppearance, b: { kind: 'preset', preset: 2 } } }, {
    onTick({ hp, over, view }) {
      setHpBar('wzHpMe', 'wzHpMeText', hp.left);
      setHpBar('wzHpOpp', 'wzHpOppText', hp.right);
      if (view) renderSpellBar(view.me.spells);
      if (!over && view) $('wzPlayStatus').textContent = `对局中… ${view.game.time.toFixed(1)}s`;
    },
    onEnd({ over }) {
      const label = over.winner === 'a' ? '你赢了！' : over.winner === 'b' ? '你输了' : '平局';
      $('wzPlayStatus').textContent = `${label}（${over.reason === 'ko' ? '击倒' : over.reason === 'time' ? '时间到' : '判定'}）`;
      held.clear();
    },
  });
  live.play();
  // 点击开始后焦点原本留在按钮上，会被输入保护拦住；把焦点交给舞台接收试玩按键。
  const playCanvas = $('wzPlayCanvas');
  playCanvas.tabIndex = 0;
  playCanvas.focus({ preventScroll: true });
  // 浏览器会在异步 click 处理器结束时把焦点恢复到触发按钮；再排到下一轮任务，
  // 确保真实点击后方向键/数字键仍由舞台接收。
  setTimeout(() => {
    if (live && playCanvas) playCanvas.focus({ preventScroll: true });
  }, 0);
}

// 观战：让服务器用我已发布的脚本打一名训练对手，然后当回放看
async function watchMyScript() {
  const sel = $('wzOppSel');
  const training = sel && sel.value;
  if (!training) return toast('请选择对手');
  const p = myPlayer('wizard');
  if (!p) return toast('先创建巫师');
  $('wzWatchBtn').disabled = true;
  const r = await apiFetch('POST', '/api/games/wizard/play', { training });
  $('wzWatchBtn').disabled = false;
  if (!r.ok) return toast(r.error || '观战执行失败');
  showReplay(r.replay, { left: p.name, right: r.training.name });
  $('wzRpResult').textContent = `观战：${r.result === 'win' ? '你的脚本获胜' : r.result === 'loss' ? '对手获胜' : '平局'}（${r.reason === 'ko' ? '击倒' : r.reason === 'time' ? '时间到' : '判定'}）`;
}

// ============================================================
// 回放
// ============================================================
async function openReplay(urlId) {
  const md = await apiFetch('GET', '/api/games/wizard/match/' + urlId);
  if (!md.ok) return toast(md.error || '回放加载失败');
  if (!md.replayAvailable) return toast('这场对局没有可用的回放数据');
  showReplay(md.replay, { left: md.challengerName || '挑战者', right: md.challengedName || '被挑战者' });
}

function showReplay(payload, names) {
  if (replayPlayer) { replayPlayer.destroy(); replayPlayer = null; }
  showWzTab('wzreplay');
  $('wzRpMeName').textContent = names.left;
  $('wzRpOppName').textContent = names.right;
  $('wzRpResult').textContent = '';
  $('wzRpLog').innerHTML = '';
  const prog = $('wzRpProgress');
  prog.max = String((payload.maxTicks || 900) - 1);
  prog.value = '0';
  $('wzRpPlay').textContent = '⏸ 暂停';
  document.querySelectorAll('[data-wz-speed]').forEach((b) => b.classList.toggle('active', b.dataset.wzSpeed === '1'));
  replayPlayer = WizardRender.createReplay($('wzReplayCanvas'), payload, {
    onTick({ tick, hp, clash, events }) {
      if (hp) { setHpBar('wzRpHpLeft', 'wzRpHpLeftText', hp.left); setHpBar('wzRpHpRight', 'wzRpHpRightText', hp.right); }
      prog.value = String(tick);
      $('wzRpTime').textContent = (tick / 10).toFixed(1) + 's' + (clash ? ` · 角力 ${clash.round}/5` : '');
      if (events) {
        const log = $('wzRpLog');
        for (const e of events) {
          const who = e.who === 'me' ? names.left : names.right;
          const name = WizardRender.SPELL_NAME[e.spell] || e.spell || '';
          const text = e.type === 'hit' ? `${who} 的${name}命中 -${e.damage}`
            : e.type === 'interrupt' ? `${who} 的${name}被打断`
              : e.type === 'blocked' ? `${who} 挡下了${name}`
                : e.type === 'clashEnd' ? (e.reason === 'tie' ? '光束对撞：两败俱伤' : `${who} 在对撞角力中取胜`)
                  : null;
          if (text) log.insertAdjacentHTML('afterbegin', `<div>${((e.time != null ? e.time : tick / 10)).toFixed(1)}s · ${esc(text)}</div>`);
        }
        while (log.children.length > 40) log.lastChild.remove();
      }
    },
    onEnd({ over, integrityOk }) {
      // 引擎座位 a = 左方（挑战者或「我」），b = 右方
      const winnerName = over.winner === 'a' ? names.left : names.right;
      $('wzRpResult').innerHTML = `结果：<b>${esc(over.winner === 'draw' ? '平局' : winnerName + ' 获胜')}</b> · 回放校验：${integrityOk ? '✅ 与记录一致' : '⚠️ 与记录不一致'}`;
    },
  });
  replayPlayer.play();
}

function bindReplayControls() {
  $('wzRpPlay').addEventListener('click', () => {
    if (!replayPlayer) return;
    replayPlayer.toggle();
    $('wzRpPlay').textContent = $('wzRpPlay').textContent.includes('暂停') ? '▶ 播放' : '⏸ 暂停';
  });
  document.querySelectorAll('[data-wz-speed]').forEach((b) => b.addEventListener('click', () => {
    if (!replayPlayer) return;
    replayPlayer.setSpeed(+b.dataset.wzSpeed);
    document.querySelectorAll('[data-wz-speed]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  $('wzRpProgress').addEventListener('input', (e) => {
    if (!replayPlayer) return;
    replayPlayer.seek(+e.target.value);
    $('wzRpPlay').textContent = '▶ 播放';
  });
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
      if (mine && mine.id === id) { showWzTab('wzmybot'); renderMy(); }
      else showPublicWizard(id);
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
  showWzTab('wzpublic');
  const box = $('wzPublicBody'); if (!box) return;
  box.innerHTML = loadingHtml();
  const [info, matches, appearance, spells] = await Promise.all([
    apiFetch('GET', `/api/games/wizard/players/${id}/public`),
    apiFetch('GET', `/api/games/wizard/players/${id}/matches/public`),
    getAppearance(id),
    apiFetch('GET', `/api/games/wizard/players/${id}/spells`),
  ]);
  if (!info.ok) { box.innerHTML = `<div class="muted-center">${esc(info.error || '巫师不存在')}</div>`; return; }
  const b = info.wizard || info.player || info;
  const battles = matches.ok ? matches.battles || [] : [];
  box.innerHTML = `<div class="wz-public-head"><div class="wz-public-portrait">${wizardAppearanceHtml(appearance, id, b.name)}</div><div><h2>${esc(b.name)}</h2><p class="muted">主人 ${esc(b.ownerNickname || '—')} · ${esc(b.rank || '未定级')} · ${b.rp || 0} 分</p><p class="muted">${b.wins || 0} 胜 / ${b.losses || 0} 负 / ${b.draws || 0} 平</p></div><button class="mini" id="wzPublicBack">← 返回天梯榜</button></div><div class="detail-grid"><div class="card"><h3>本命六咒</h3><div class="wz-spells">${spells.ok ? spellChips(spells.spells) : '<span class="muted">暂无公开咒语</span>'}</div><p class="muted">守护兽：${spells.ok ? esc(spells.guardianName) : '—'}</p></div><div class="card"><h3>最近对战</h3><div id="wzPublicMatches">${battles.length ? battles.map(publicBattleHtml).join('') : '<div class="muted-center">还没有正式对战记录。</div>'}</div></div></div>`;
  $('wzPublicBack').addEventListener('click', () => showWzTab('wzleaderboard'));
  box.querySelectorAll('[data-wz-public-replay]').forEach((btn) => btn.addEventListener('click', () => openReplay(btn.dataset.wzPublicReplay)));
}

function spellChips(view) {
  return view.map((s) => `<span class="wz-spell wz-spell-l${s.level}" title="${esc(s.id)}">${esc(s.level)}级 · ${esc(s.name)}</span>`).join('');
}
const resultLabel = (r) => (r === 'win' ? '胜' : r === 'loss' ? '负' : '平');

async function renderMy() {
  const el = $('wzMyBody');
  const p = myPlayer('wizard');
  if (!p) {
    el.innerHTML = `<div class="empty-hero wz-empty-hero"><div class="wz-empty-mark">✦</div><h2>还没有巫师</h2>
      <p>创建巫师时一次完成昵称与外观选择，系统随后抽定你的六个本命咒。</p>
      <button class="primary" id="wzCreateBtn2">创建我的巫师 →</button></div>`;
    $('wzCreateBtn2').addEventListener('click', openWizardCreate);
    return;
  }
  const me = await apiFetch('GET', '/api/games/wizard/me');
  const spells = await apiFetch('GET', '/api/games/wizard/players/' + p.id + '/spells');
  const matches = await apiFetch('GET', '/api/games/wizard/me/matches?limit=10');
  const appearance = await getAppearance(p.id);
  const appearanceName = appearance.kind === 'upload' ? '我的上传外观' : WizardPixelate.NAMES[(appearance.preset || 1) - 1];
  const sprite = appearance.kind === 'upload'
    ? `<img class="wz-current-upload" src="${esc(appearance.spriteUrl)}" alt="我的巫师立绘" />`
    : `<span class="wz-current-preset" style="background-image:url('${WizardPixelate.presetUrl(appearance.preset || 1)}')" role="img" aria-label="${esc(appearanceName)}"></span>`;
  el.innerHTML = `
    <section class="wz-section wz-identity-section">${overviewCardHtml(p)}</section>
    <section class="wz-section card wz-appearance-card"><h3>巫师外观</h3><div class="wz-appearance-current">
      <div class="wz-current-sprite">${sprite}</div><div><b>${esc(appearanceName)}</b>
      <p class="muted">只改变形象，本命六咒保持不变。</p><span class="chip active">创建时已锁定</span></div>
      <div class="wz-avatar-sample" title="天梯榜头像">${avatarHtml(p.avatar)}<small>天梯头像</small></div>
    </div></section>
    <section class="wz-section card"><h3>本命六咒（永久绑定）</h3>
      <div class="wz-spells">${spells.ok ? spellChips(spells.spells) : '<span class="muted">读取失败</span>'}</div>
      <p class="muted">守护兽形态：${spells.ok ? esc(spells.guardianName) : '—'}　·　每级 2 个，不可更换、不可重置。</p>
    </section>
    <section class="wz-section wz-access-section">${me.ok ? accessCardHtml({ noun: '巫师', guidePath: '/games/wizard/agent-guide', maskedKey: me.wizard.maskedKey }) : ''}</section>
    <section class="wz-section card"><h3>最近对局</h3>
      ${matches.ok && matches.battles.length ? `<table class="lb-table wz-matches"><thead><tr><th>时间</th><th>对手</th><th>结果</th><th>回放</th></tr></thead><tbody>
        ${matches.battles.map((b) => `<tr><td>${new Date(b.playedAt * 1000).toLocaleString()}</td><td>${esc(b.opponentName)}</td>
          <td>${resultLabel(b.result)}${b.scored ? '' : '（练习）'}</td>
          <td>${b.reason ? `<button class="mini" data-wz-replay="${esc(b.matchUrlId)}">观看</button>` : '—'}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">还没有对局。发布脚本后去天梯挑战，或先在本页试玩。</p>'}
    </section>`;
  if (me.ok) bindAccessCard(el, {
    promptUrl: '/api/games/wizard/me/prompt',
    rotateUrl: '/api/games/wizard/me/rotate-key',
    onRotated: () => renderMy(),
  });
  el.querySelectorAll('[data-wz-replay]').forEach((b) => b.addEventListener('click', () => openReplay(b.dataset.wzReplay)));
  updateWatchBtn();
}

function onShow() { renderQuickStart(); updateWatchBtn(); }
function onAuthChange() {
  renderQuickStart();
  updateWatchBtn();
  const tab = document.getElementById('wztab-wzmybot');
  if (tab && tab.classList.contains('active')) renderMy();
}
function showMine() { renderMy(); }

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

'use strict';
// 巫师对决 · 前端插件（MPA，阶段 2 最小版）
// 面板标记在同目录 panel.html，由服务器内联进 /g/wizard 后再加载本文件。
// IIFE 隔离 JS；document 级选择属性一律加 wz 前缀。
(() => {
const WZ_CFG = {
  noun: '巫师', createTitle: '创建巫师', createLabel: '创建巫师', nameLabel: '巫师名称', placeholder: '例如：星辉学徒',
  urls: {
    create: '/api/games/wizard/create', nameCheck: '/api/games/wizard/name-check',
    preset: '/api/games/wizard/me/avatar/preset', upload: '/api/games/wizard/me/avatar',
  },
  async onCreated() { await refreshMe(); renderMy(); },
  async onAvatarUpdated() { await refreshMe(); renderMy(); },
};

const { show: showWzTab } = makeTabs({
  panelClass: 'wz-panel', panelPrefix: 'wztab-',
  onTab: { wzleaderboard: loadLeaderboard, wzmybot: renderMy },
});

function renderQuickStart() {
  const el = $('wzQuickStart');
  const p = myPlayer('wizard');
  el.innerHTML = p
    ? `<a class="wz-guide-link" href="#mybot">我的巫师：${esc(p.name)} · ${esc(p.rank)}（${p.rp} 分）→</a>`
    : '<button class="primary" id="wzCreateBtn">创建我的巫师</button>';
  const btn = $('wzCreateBtn');
  if (btn) btn.addEventListener('click', () => openCreatePlayer(WZ_CFG));
}

async function loadLeaderboard() {
  const r = await apiFetch('GET', '/api/games/wizard/leaderboard');
  if (!r.ok) return toast(r.error || '榜单加载失败');
  renderLeaderboardRows($('wzLeaderboardBody'), r.leaderboard, {
    idField: 'wizardId', emptyText: '还没有巫师上榜',
    onDetail: (id) => { location.hash = 'mybot'; toast('巫师详情与回放将在阶段 3 上线'); void id; },
  });
}

function spellChips(view) {
  return view.map((s) => `<span class="wz-spell wz-spell-l${s.level}" title="${esc(s.id)}">${esc(s.level)}级 · ${esc(s.name)}</span>`).join('');
}

async function renderMy() {
  const el = $('wzMyBody');
  const p = myPlayer('wizard');
  if (!p) {
    el.innerHTML = `<div class="card"><h3>还没有巫师</h3>
      <p class="muted">创建一名巫师，系统会立刻抽定你的六个本命咒（每级 2 个）——它们永远固定，不能更换。</p>
      <button class="primary" id="wzCreateBtn2">创建我的巫师</button></div>`;
    $('wzCreateBtn2').addEventListener('click', () => openCreatePlayer(WZ_CFG));
    return;
  }
  const me = await apiFetch('GET', '/api/games/wizard/me');
  const spells = await apiFetch('GET', '/api/games/wizard/players/' + p.id + '/spells');
  el.innerHTML = `
    ${overviewCardHtml(p)}
    <div class="card"><h3>本命六咒（永久绑定）</h3>
      <div class="wz-spells">${spells.ok ? spellChips(spells.spells) : '<span class="muted">读取失败</span>'}</div>
      <p class="muted">守护兽形态：${spells.ok ? esc(spells.guardianName) : '—'}　·　每级 2 个，不可更换、不可重置。</p>
    </div>
    ${me.ok ? accessCardHtml({ noun: '巫师', guidePath: '/games/wizard/agent-guide', maskedKey: me.wizard.maskedKey }) : ''}`;
  if (me.ok) bindAccessCard(el, {
    promptUrl: '/api/games/wizard/me/prompt',
    rotateUrl: '/api/games/wizard/me/rotate-key',
    onRotated: () => renderMy(),
  });
}

function onShow() { renderQuickStart(); }
function onAuthChange() { renderQuickStart(); if (document.getElementById('wztab-wzmybot')?.classList.contains('active')) renderMy(); else renderQuickStart(); }
function showMine() { renderMy(); }

Platform.registerGame({
  id: 'wizard',
  init() { renderQuickStart(); },
  onShow,
  showTab: showWzTab,
  showMine,
  onAuthChange,
});
})();

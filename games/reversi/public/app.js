'use strict';
// 黑白棋 · 前端插件（MPA）
// 面板标记在同目录 panel.html，由服务器内联进游戏页 /g/reversi 后再加载本文件。
// 整个文件包在 IIFE 内：所有声明均为本游戏私有，跨游戏零命名碰撞；对外只经
// Platform.registerGame 暴露插件对象。壳工具（$ / apiFetch / esc / toast / avatarHtml /
// openModal / closeModal / popup / copyText / ME / RES_LABEL / RES_CLS 等）是壳脚本的
// 全局词法绑定，闭包内直接可用。
// DOM 命名空间：document 级查询属性仍须加 rv 前缀——IIFE 只隔离 JS 命名，DOM 是全站共享的。
(() => {
const RV_W = 8, RV_H = 8;
const RV_REASON_LABEL = {
  boardFull: '棋盘下满 · 子数定胜负', noMoves: '双方无落点 · 子数定胜负',
  aggregate: '双局合计', draw: '平局', illegal: '非法落点判负', runtime: '超时/异常判负', error: '运行异常判负',
};
const RV_SIDE_LABEL = { black: '黑方', white: '白方' };
const RV_TUT_STEPS = [
  { title: '棋盘与目标', body: '<p class="tut-p"><b>8×8 棋盘</b>，共 64 格。开局中央四格交叉摆放：白在 d4、e5，黑在 e4、d5，<b>黑先</b>。<br><br><b>目标：</b>终局时棋盘上己方颜色的棋子比对方多。没有吃子，只有翻面。</p>' },
  { title: '落子与夹子', body: '<p class="tut-p">轮到你时，在一个<b>空格</b>落子。落子必须在横、竖、斜某个方向上，<b>夹住</b>一段连续的对方棋子，末端是一枚己方棋子；被夹住的对方棋子全部翻成你的颜色。<br><br>夹不住任何对方棋子的格子不能下。</p>' },
  { title: '八个方向', body: '<p class="tut-p">方向有<b>八个</b>：东、东北、北、西北、西、西南、南、东南。<br><br>八个方向分别判定，一次落子可以同时在多个方向翻子。角上（a1、a8、h1、h8）的棋子一旦占住就永远翻不掉，通常最有价值。</p>' },
  { title: '停一手与终局', body: '<p class="tut-p">轮到你时如果<b>没有任何合法落点</b>，引擎自动为你停一手，不会调用你的脚本；对方继续落子。<br><br>当棋盘下满，或<b>双方都没有合法落点</b>时，对局结束。棋子多者胜，相等判和。</p>' },
  { title: '双局制与计分', body: '<p class="tut-p">正式挑战是<b>双局制</b>：挑战者第 1 局执黑、第 2 局执白，双方各执先手一次。<br><br>每局按终局子数定胜负；每局胜 2 分、平 1 分、负 0 分，两局合计多者赢得本场，相等判和。</p>' },
];

// ============================================================
// 二级导航：试玩 / 天梯榜 / 我的棋手 / Agent 指南 —— 壳的 makeTabs 共享组件
// ============================================================
const { show: showRvTab } = makeTabs({
  panelClass: 'rvtab-panel', panelPrefix: 'rvtab-',
  onTab: { rvleaderboard: loadRvLeaderboard, rvmybot: renderMyReversi },
});
document.querySelectorAll('[data-rvplaymode]').forEach((btn) => btn.addEventListener('click', () => {
  const m = btn.dataset.rvplaymode;
  document.querySelectorAll('[data-rvplaymode]').forEach((x) => x.classList.toggle('active', x.dataset.rvplaymode === m));
  $('rvPlayControls').classList.toggle('hidden', m !== 'ai');
  $('rvLocalControls').classList.toggle('hidden', m !== 'local');
}));
$('rvRulesHint').addEventListener('click', () => {
  const hidden = $('rvRulesPanel').classList.toggle('hidden');
  $('rvRulesHint').textContent = hidden ? '规则速览 ▾' : '规则速览 ▴';
});

// ============================================================
// 玩法教程（多步骤弹窗）
// ============================================================
let rvTutCur = 0;
function rvTutRenderStep() {
  const step = RV_TUT_STEPS[rvTutCur];
  $('rvTutBody').innerHTML = `<div class="tut-card">${step.body}</div>`;
  document.querySelectorAll('#rvTutSteps .tut-chip').forEach((c, i) => c.classList.toggle('on', i === rvTutCur));
  $('rvTutDots').textContent = (rvTutCur + 1) + ' / ' + RV_TUT_STEPS.length;
  $('rvTutPrev').style.visibility = rvTutCur === 0 ? 'hidden' : 'visible';
  $('rvTutNext').textContent = rvTutCur === RV_TUT_STEPS.length - 1 ? '开始试玩 ✓' : '下一步 →';
}
$('rvTutSteps').innerHTML = RV_TUT_STEPS.map((s, i) => `<button class="tut-chip" data-i="${i}">${['①', '②', '③', '④', '⑤'][i]} ${esc(s.title)}</button>`).join('');
document.querySelectorAll('#rvTutSteps .tut-chip').forEach((c) => c.addEventListener('click', () => { rvTutCur = +c.dataset.i; rvTutRenderStep(); }));
$('rvTutPrev').addEventListener('click', () => { if (rvTutCur > 0) { rvTutCur--; rvTutRenderStep(); } });
$('rvTutNext').addEventListener('click', () => { if (rvTutCur < RV_TUT_STEPS.length - 1) { rvTutCur++; rvTutRenderStep(); } else closeModal('rvTutorialModal'); });
$('rvTutorialBtn').addEventListener('click', () => { rvTutCur = 0; openModal('rvTutorialModal'); rvTutRenderStep(); });

// ============================================================
// 创建棋手 / 更换头像：复用壳的通用选手创建组件
// ============================================================
const RV_PLAYER_CFG = {
  noun: '棋手', createTitle: '创建棋手', createLabel: '创建棋手', nameLabel: '棋手名称', placeholder: '例如：占角高手',
  urls: {
    create: '/api/games/reversi/create', nameCheck: '/api/games/reversi/name-check',
    preset: '/api/games/reversi/me/avatar/preset', upload: '/api/games/reversi/me/avatar',
  },
  async onCreated() { await refreshMe(); toast('棋手已创建'); showRvDetail(); },
  async onAvatarUpdated() { await refreshMe(); showRvDetail(); },
};
function openCreateReversi() { openCreatePlayer(RV_PLAYER_CFG); }
function openReversiAvatarEditor(currentAvatar) { openAvatarEditorShared(RV_PLAYER_CFG, currentAvatar); }

async function renderMyReversi() {
  const box = $('rvMybotBody');
  if (!(ME && ME.account)) { box.innerHTML = '<div class="empty-hero"><h2>请先登录</h2><p>登录后即可创建并管理你的棋手。</p></div>'; return; }
  box.innerHTML = loadingHtml();
  const r = await apiFetch('GET', '/api/games/reversi/me');
  if (r.__status === 404) {
    box.innerHTML = '<div class="empty-hero"><h2>你还没有棋手</h2><p>创建一名棋手，拿到它的棋手密钥，交给你的 Agent 来编写策略。</p><button class="primary" id="rvCreateOpen">创建棋手 →</button></div>';
    $('rvCreateOpen').addEventListener('click', openCreateReversi);
    return;
  }
  if (!r.ok) { box.innerHTML = `<div class="muted-center">${esc(r.error)}</div>`; return; }
  const b = r.reversi;
  const empty = b.status === 'empty';
  box.innerHTML = `
    <div class="bot-card">
      <div class="av">${avatarHtml(b.avatar)}</div>
      <div class="grow">
        <h2>${esc(b.name)} ${empty ? '<span class="chip empty">空脚本</span>' : '<span class="chip active">可对战</span>'} <span class="chip ver">v${b.currentVersion}</span></h2>
        <div class="stat-row"><span>${esc(b.rank)} · 段位分 ${b.rp || 0} · 天梯排名 ${b.rankPosition ? '#' + b.rankPosition : '—'}</span></div>
        ${empty ? '<div class="warn-box" style="margin-top:10px">脚本为空，棋手尚不能对战 —— 进入详情，复制 Prompt 交给 Agent 提交首个版本。</div>' : ''}
      </div>
      <div class="actions"><button class="primary" id="rvGoDetail">详情</button></div>
    </div>`;
  $('rvGoDetail').addEventListener('click', () => showRvDetail());
}

// ============================================================
// 棋手详情（自己）
// ============================================================
async function showRvDetail() {
  showRvTab('rvdetail');
  const box = $('rvDetailBody'); box.innerHTML = loadingHtml();
  const r = await apiFetch('GET', '/api/games/reversi/me');
  if (!r.ok) { box.innerHTML = `<div class="muted-center">${esc(r.error)}</div>`; return; }
  const b = r.reversi;
  const empty = b.status === 'empty';
  box.innerHTML = `
    <div class="detail-head">
      <div class="av">${avatarHtml(b.avatar)}</div>
      <div><h2>${esc(b.name)}</h2><div class="muted">当前工作版本：v${b.currentVersion}${empty ? '（空脚本）' : ''}</div></div>
      <div style="margin-left:auto"><button class="mini" id="rvEditAvatarBtn">更换头像</button></div>
    </div>
    <div class="detail-grid">
      ${overviewCardHtml(b)}
      ${accessCardHtml({ noun: '棋手', guidePath: '/games/reversi/agent-guide', maskedKey: b.maskedKey })}
    </div>
    <div class="subtabs">
      <button class="subtab active" data-rvsub="versions">版本</button>
      <button class="subtab" data-rvsub="matches">对战记录</button>
    </div>
    <div id="rvSubBody"></div>`;

  $('rvEditAvatarBtn').addEventListener('click', () => openReversiAvatarEditor(b.avatar));
  bindAccessCard(box, { promptUrl: '/api/games/reversi/me/prompt', rotateUrl: '/api/games/reversi/me/rotate-key', onRotated: showRvDetail });
  box.querySelectorAll('[data-rvsub]').forEach((s) => s.addEventListener('click', () => {
    box.querySelectorAll('[data-rvsub]').forEach((x) => x.classList.toggle('active', x === s));
    s.dataset.rvsub === 'versions' ? loadRvVersions() : loadRvMyMatches();
  }));
  loadRvVersions();
}

async function loadRvVersions() {
  const box = $('rvSubBody'); box.innerHTML = loadingHtml();
  const r = await apiFetch('GET', '/api/games/reversi/me/versions');
  if (!r.ok) { box.innerHTML = `<div class="muted-center">${esc(r.error)}</div>`; return; }
  renderVersionList(box, r.versions, '/api/games/reversi/me/version');
}

// ---- 对战列表（按场展示：一场只留一个统一回放入口，两局在弹窗内切换；我的详情页 / 公开详情页共用）----
function rvBattleCardHtml(b) {
  const rp = b.scored === 0
    ? '<span class="rp-delta practice">练习赛·不计分</span>'
    : b.rpDelta == null
      ? '<span class="rp-delta">RP —</span>'
      : `<span class="rp-delta ${b.rpDelta >= 0 ? 'up' : 'down'}">RP ${b.rpDelta >= 0 ? '+' : ''}${b.rpDelta}</span>`;
  const games = (b.games || []).map((g) =>
    `<span class="game-pill ${RES_CLS[g.result]}">第${g.gameNo}局·执${g.mySide === 'black' ? '黑' : '白'} ${RES_LABEL[g.result] || g.result}</span>`).join('');
  return `<div class="match-row">
    <span class="chip ${RES_CLS[b.result]}">${RES_LABEL[b.result]}</span>
    <span class="m-av">${avatarHtml(b.opponentAvatar)}</span>
    <div class="grow">
      <b>vs ${esc(b.opponentName)}</b> ${rp}
      <div class="vmeta">${esc(RV_REASON_LABEL[b.reason] || b.reason || '')} · 共 ${b.turns || 0} 手 · ${new Date(b.playedAt).toLocaleString()}</div>
      ${games ? `<div class="game-pills">${games}</div>` : ''}
    </div>
    <button class="mini" data-rvbattle="${esc(b.matchUrlId)}">回放</button>
  </div>`;
}
function bindRvReplays(root, battles) {
  root.querySelectorAll('[data-rvbattle]').forEach((btn) => btn.addEventListener('click', () => {
    const b = battles.find((x) => x.matchUrlId === btn.dataset.rvbattle);
    if (b) openRvBattleReplay(b);
  }));
}
async function loadRvMyMatches() {
  const box = $('rvSubBody'); box.innerHTML = loadingHtml();
  const r = await apiFetch('GET', '/api/games/reversi/me/matches');
  if (!r.ok) { box.innerHTML = `<div class="muted-center">${esc(r.error)}</div>`; return; }
  if (!r.battles.length) { box.innerHTML = '<div class="muted-center">还没有正式对战记录。</div>'; return; }
  box.innerHTML = r.battles.map(rvBattleCardHtml).join('');
  bindRvReplays(box, r.battles);
}

// ============================================================
// 公开棋手详情页（他人）
// ============================================================
async function showRvPublic(id) {
  showRvTab('rvpublic');
  const box = $('rvPublicBody'); box.innerHTML = loadingHtml();
  const [info, ms] = await Promise.all([
    apiFetch('GET', `/api/games/reversi/players/${id}/public`),
    apiFetch('GET', `/api/games/reversi/players/${id}/matches/public`),
  ]);
  if (!info.ok) { box.innerHTML = `<div class="muted-center">${esc(info.error)}</div>`; return; }
  const b = info.reversi;
  const battles = ms.ok ? ms.battles : [];
  box.innerHTML = `
    <div class="detail-head">
      <div class="av">${avatarHtml(b.avatar)}</div>
      <div>
        <h2>${esc(b.name)}</h2>
        <div class="muted">玩家 ${esc(b.ownerNickname)} · ${b.status === 'empty' ? '待提交脚本' : '可对战'}</div>
      </div>
      <div style="margin-left:auto"><button class="mini" id="rvBackToLb">← 返回天梯榜</button></div>
    </div>
    <div class="detail-grid">
      ${overviewCardHtml(b, { showStatus: false })}
      <div class="card">
        <h3>最近对战（${battles.length}）</h3>
        <div id="rvPubMatches">${battles.length ? '' : '<div class="muted-center">还没有正式对战记录。</div>'}</div>
      </div>
    </div>`;
  $('rvBackToLb').addEventListener('click', () => showRvTab('rvleaderboard'));
  const list = $('rvPubMatches');
  if (battles.length) { list.innerHTML = battles.map(rvBattleCardHtml).join(''); bindRvReplays(list, battles); }
}

// ============================================================
// 天梯
// ============================================================
async function loadRvLeaderboard() {
  const tbody = $('rvLbBody');
  tbody.innerHTML = '<tr><td colspan="7" class="muted-center"><span class="spinner"></span>加载中…</td></tr>';
  const data = await apiFetch('GET', '/api/games/reversi/leaderboard');
  if (!data.ok) { tbody.innerHTML = `<tr><td colspan="7" class="muted-center">${esc(data.error || '加载失败')}</td></tr>`; return; }
  renderLeaderboardRows(tbody, data.leaderboard, {
    idField: 'reversiId', emptyText: '暂无棋手',
    onDetail: (id) => { const mine = myPlayer('reversi'); mine && mine.id === id ? showRvDetail() : showRvPublic(id); },
  });
}
$('rvRefreshLb').addEventListener('click', loadRvLeaderboard);

// ============================================================
// 对手清单 + 棋手搜索
// ============================================================
async function loadRvOpponents() {
  const sel = $('rvOppSel'); sel.innerHTML = '';
  for (const t of window.ReversiTraining.TRAINING_BOTS) {
    const opt = document.createElement('option');
    opt.value = 'training:' + t.id; opt.textContent = `${t.name}（训练棋手）`;
    sel.appendChild(opt);
  }
  const r = await apiFetch('GET', '/api/games/reversi/opponents');
  if (!r.ok) return;
  for (const p of r.players) {
    const opt = document.createElement('option');
    opt.value = 'player:' + p.reversiId; opt.textContent = `${p.name}（${p.ownerNickname} · ${p.rank}）`;
    sel.appendChild(opt);
  }
}
let rvSearchTimer = null;
$('rvBotSearch').addEventListener('input', () => {
  clearTimeout(rvSearchTimer);
  const q = $('rvBotSearch').value.trim();
  const box = $('rvBotSearchResults');
  if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  rvSearchTimer = setTimeout(async () => {
    const r = await apiFetch('GET', '/api/games/reversi/players/search?q=' + encodeURIComponent(q));
    if (!r.ok || !r.players.length) { box.classList.add('hidden'); box.innerHTML = '<div class="search-empty">没有找到棋手</div>'; box.classList.remove('hidden'); return; }
    box.innerHTML = r.players.map((p) => `<div class="search-item" data-id="${p.reversiId}" data-name="${esc(p.name)}"><div class="s-info"><b>${esc(p.name)}</b><small>${esc(p.ownerNickname)} · ${esc(p.rank)}</small></div>${p.playable ? '' : '<span class="s-tag">未发布</span>'}</div>`).join('');
    box.classList.remove('hidden');
    box.querySelectorAll('[data-id]').forEach((el) => el.addEventListener('click', () => {
      const id = +el.dataset.id, name = el.dataset.name;
      const val = 'player:' + id;
      let opt = $('rvOppSel').querySelector(`option[value="${val}"]`);
      if (!opt) { opt = document.createElement('option'); opt.value = val; opt.textContent = `${name}（搜索）`; $('rvOppSel').appendChild(opt); }
      $('rvOppSel').value = val;
      $('rvBotSearch').value = '';
      box.classList.add('hidden'); box.innerHTML = '';
    }));
  }, 300);
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#rvBotSearch') && !e.target.closest('#rvBotSearchResults')) {
    $('rvBotSearchResults').classList.add('hidden');
  }
});

// ============================================================
// 对局回放（逐帧）：用浏览器本地规则核心从 initialBoard 顺着 history 重建棋盘。
// history 由服务器白名单输出，含真实落子与自动停一手；回放只重放实际发生过的翻子。
// ============================================================
let rvReplay = { frames: [], cur: 0, playing: false, timer: null, meta: null, names: null, blackSeat: 'a', prevCur: null };

function rvCloneBoard(b) { return b.map((col) => col.slice()); }
function rvBuildReplayFrames(initialBoard, history, blackSeat) {
  let board = rvCloneBoard(initialBoard);
  const frames = [{ board: rvCloneBoard(board), step: null }];
  for (const h of history) {
    if (!h || h.pass || !h.action) { frames.push({ board: rvCloneBoard(board), step: h }); continue; }
    const nb = rvCloneBoard(board);
    const side = h.side || (h.seat === blackSeat ? 'black' : 'white');
    const [x, y] = h.action.at;
    nb[x][y] = side;
    for (const [fx, fy] of (h.flipped || [])) nb[fx][fy] = side;
    board = nb;
    frames.push({ board: rvCloneBoard(board), step: h });
  }
  return frames;
}
function rvRCellAt(x, y) { return document.querySelector(`#rvRBoard .rv-cell[data-x="${x}"][data-y="${y}"]`); }
function rvBuildReplayBoardCells() {
  const board = $('rvRBoard'); board.innerHTML = '';
  for (let y = RV_H - 1; y >= 0; y--) for (let x = 0; x < RV_W; x++) {
    const cell = document.createElement('div');
    cell.className = 'rv-cell' + ((x + y) % 2 ? ' alt' : '');
    cell.dataset.x = x; cell.dataset.y = y;
    board.appendChild(cell);
  }
}
function rvReplayOwnerName(seat) {
  return seat === 'a' ? (rvReplay.names?.a || '甲方') : (rvReplay.names?.b || '乙方');
}
function rvReplayRenderFrame() {
  const f = rvReplay.frames[rvReplay.cur];
  document.querySelectorAll('#rvRBoard .rv-cell').forEach((c) => { c.classList.remove('last', 'lastfrom'); c.innerHTML = ''; });
  let black = 0, white = 0;
  const forward = rvReplay.prevCur !== null && rvReplay.cur === rvReplay.prevCur + 1;
  const step = f.step;
  for (let x = 0; x < RV_W; x++) for (let y = 0; y < RV_H; y++) {
    const cell = f.board[x][y];
    if (!cell) continue;
    if (cell === 'black') black++; else white++;
    const el = rvRCellAt(x, y);
    if (!el) continue;
    const disc = document.createElement('div');
    disc.className = 'rv-disc ' + cell;
    if (forward && step && !step.pass && step.action) {
      const [ax, ay] = step.action.at;
      if (ax === x && ay === y) disc.classList.add('rv-drop');
      if ((step.flipped || []).some((p) => p[0] === x && p[1] === y)) disc.classList.add('rv-flipped');
    }
    el.appendChild(disc);
  }
  if (step && !step.pass && step.action) {
    const [x, y] = step.action.at;
    rvRCellAt(x, y)?.classList.add('last');
  }
  rvReplay.prevCur = rvReplay.cur;

  $('rvRBlackCount').textContent = black;
  $('rvRWhiteCount').textContent = white;
  const blackOwner = rvReplay.blackSeat === 'a' ? (rvReplay.names?.a || '甲方') : (rvReplay.names?.b || '乙方');
  const whiteOwner = rvReplay.blackSeat === 'a' ? (rvReplay.names?.b || '乙方') : (rvReplay.names?.a || '甲方');
  $('rvRBlackName').innerHTML = `<span class="side-label">黑方</span><span class="side-owner">${esc(blackOwner)}</span>`;
  $('rvRWhiteName').innerHTML = `<span class="side-label">白方</span><span class="side-owner">${esc(whiteOwner)}</span>`;
  $('rvRBlackOwner').textContent = blackOwner;
  $('rvRTurnNo').textContent = rvReplay.cur;
  $('rvRPlyIndicator').textContent = rvReplay.frames.length > 1 ? `第 ${rvReplay.cur} / ${rvReplay.frames.length - 1} 手` : '—';
  document.querySelectorAll('#rvRMoveList li').forEach((li, i) => li.classList.toggle('cur', i === rvReplay.cur - 1));
  document.querySelector('#rvRMoveList li.cur')?.scrollIntoView({ block: 'nearest' });

  const banner = $('rvRResultBanner');
  if (rvReplay.cur === rvReplay.frames.length - 1 && rvReplay.meta) {
    const m = rvReplay.meta;
    const winnerName = m.winner === 'draw' ? '' : (m.winner === 'challenger' ? m.challengerName : m.challengedName);
    banner.className = 'result-banner ' + (m.winner === 'draw' ? '' : 'win');
    banner.innerHTML = m.winner === 'draw'
      ? `和棋<small>${esc(RV_REASON_LABEL[m.reason] || m.reason)} · 共 ${m.turns} 手</small>`
      : `🏆 ${esc(winnerName)} 获胜！<small>${esc(RV_REASON_LABEL[m.reason] || m.reason)} · 共 ${m.turns} 手 · 黑 ${m.finalDiscs.black} : 白 ${m.finalDiscs.white}</small>`;
  } else {
    banner.className = 'result-banner hidden';
  }
}
function rvReplayGoTo(i) {
  rvReplay.cur = Math.max(0, Math.min(rvReplay.frames.length - 1, i));
  rvReplayRenderFrame();
}
function rvReplayPause() {
  rvReplay.playing = false;
  clearTimeout(rvReplay.timer); rvReplay.timer = null;
  $('rvRPlayPause').textContent = '▶ 播放';
}
function rvReplayTick() {
  clearTimeout(rvReplay.timer);
  if (!rvReplay.playing) return;
  if (rvReplay.cur >= rvReplay.frames.length - 1) { rvReplayPause(); return; }
  rvReplay.cur += 1;
  rvReplayRenderFrame();
  if (!rvReplay.playing) return;
  rvReplay.timer = setTimeout(rvReplayTick, +$('rvRSpeed').value);
}
function rvReplayPlay() {
  if (rvReplay.cur >= rvReplay.frames.length - 1) rvReplayGoTo(0);
  rvReplay.playing = true;
  $('rvRPlayPause').textContent = '⏸ 暂停';
  clearTimeout(rvReplay.timer);
  rvReplayTick();
}
$('rvRToStart').addEventListener('click', () => { rvReplayPause(); rvReplayGoTo(0); });
$('rvRPrev').addEventListener('click', () => { rvReplayPause(); rvReplayGoTo(rvReplay.cur - 1); });
$('rvRNext').addEventListener('click', () => { rvReplayPause(); rvReplayGoTo(rvReplay.cur + 1); });
$('rvRToEnd').addEventListener('click', () => { rvReplayPause(); rvReplayGoTo(rvReplay.frames.length - 1); });
$('rvRPlayPause').addEventListener('click', () => { rvReplay.playing ? rvReplayPause() : rvReplayPlay(); });
$('rvRSpeed').addEventListener('input', () => { if (rvReplay.playing) rvReplayPlay(); });
document.querySelector('[data-close="rvReplayModal"]')?.addEventListener('click', rvReplayPause);
$('rvReplayModal').addEventListener('click', (e) => { if (e.target.id === 'rvReplayModal') rvReplayPause(); });

function rvActionText(h, nameOf) {
  const who = nameOf ? nameOf(h.seat) : (h.seat === 'a' ? '甲方' : '乙方');
  if (h.pass) return `${who}：无合法落点，自动停一手`;
  if (!h.action) return `${who}：（无动作）`;
  const x = h.action.at[0], y = h.action.at[1];
  const side = h.side === 'black' ? '黑' : h.side === 'white' ? '白' : '';
  return `${who}：${side}落 [${x},${y}]，翻 ${(h.flipped || []).length} 子`;
}
// 一场两局：对战记录只保留一个统一回放入口，弹窗顶部 tab 切换查看每局棋谱。
const rvBattleReplay = { games: [], cur: 0 };
function openRvBattleReplay(battle) {
  rvReplayPause();
  rvBattleReplay.games = battle.games || [];
  rvBattleReplay.cur = 0;
  rvRenderReplayTabs();
  loadRvReplayGame(0);
}
function rvRenderReplayTabs() {
  const box = $('rvGameTabs');
  if (!box) return;
  if (rvBattleReplay.games.length < 2) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  box.classList.remove('hidden');
  box.innerHTML = rvBattleReplay.games.map((g, i) =>
    `<button class="game-tab${i === rvBattleReplay.cur ? ' active' : ''}" data-rvg="${i}">第 ${g.gameNo} 局 · 执${g.mySide === 'black' ? '黑' : '白'} ${RES_LABEL[g.result] || g.result}</button>`).join('');
  box.querySelectorAll('[data-rvg]').forEach((btn) => btn.addEventListener('click', () => {
    const i = +btn.dataset.rvg;
    if (i === rvBattleReplay.cur) return;
    loadRvReplayGame(i);
  }));
}
async function loadRvReplayGame(idx) {
  const g = rvBattleReplay.games[idx];
  if (!g) return;
  const r = await apiFetch('GET', '/api/games/reversi/match/' + g.matchUrlId);
  if (!r.ok) return toast(r.error || '读取失败');
  rvBattleReplay.cur = idx;
  rvRenderReplayTabs();
  rvReplayPause();
  rvBuildReplayBoardCells();
  rvReplay.blackSeat = r.challengerSide === 'black' ? 'a' : 'b';
  rvReplay.frames = rvBuildReplayFrames(r.initialBoard, r.history || [], rvReplay.blackSeat);
  rvReplay.names = { a: r.challengerName || '甲方', b: r.challengedName || '乙方' };
  rvReplay.meta = {
    winner: r.winner, reason: r.reason, turns: r.turns, finalDiscs: r.finalDiscs,
    challengerName: r.challengerName, challengedName: r.challengedName,
  };
  rvReplay.cur = 0; rvReplay.prevCur = null;
  $('rvReplayTitle').textContent = `第 ${r.gameNo} 局 · ${r.challengerName || '?'} vs ${r.challengedName || '?'}`;
  const nameOf = (seat) => rvReplayOwnerName(seat);
  $('rvRMoveList').innerHTML = (r.history || []).map((h) => `<li>${esc(rvActionText(h, nameOf))}</li>`).join('');
  openModal('rvReplayModal');
  rvReplayRenderFrame();
}

// ============================================================
// 试玩：状态、棋盘渲染与交互
// ============================================================
let rvState = null;
let rvIsLocal = false;
let rvOpponentSpec = null;
let rvLocalNames = null;
let rvLocalMatchState = null;
let rvLocalBots = null;
let rvLocalOpponentName = null;
let rvBusy = false;
let rvResultShown = false;

function rvNewSeed() { return (Date.now() ^ Math.floor(Math.random() * 1e9)) >>> 0; }
function rvOtherSeat(seat) { return seat === 'a' ? 'b' : 'a'; }
function rvSeatColor(seat) { return rvState && seat === rvState.blackSeat ? 'black' : 'white'; }
function rvSeatName(seat) {
  if (seat == null) return '—';
  if (rvIsLocal) return seat === 'a' ? (rvLocalNames?.p1 || '玩家1') : (rvLocalNames?.p2 || '玩家2');
  return seat === rvState?.humanSeat ? '你' : (rvState?.opponent || '对手');
}
function rvSideLabel(seat) { return rvSeatColor(seat) === 'black' ? '黑' : '白'; }
function rvSideOwnerName(color) {
  if (!rvState) return null;
  const seat = color === 'black' ? rvState.blackSeat : rvOtherSeat(rvState.blackSeat);
  return rvSeatName(seat);
}
function rvIsHumanSeat(seat) {
  return rvIsLocal || (rvState && seat === rvState.humanSeat);
}

function rvLocalRunUntilHumanOrEnd() {
  const eng = window.ReversiEngine;
  const core = window.ReversiRules;
  const ms = rvLocalMatchState;
  while (true) {
    const actions = eng.legalActionsForSeat(ms, ms.turnSeat);
    if (actions.length === 0) {
      const over = core.gameOver(ms.board);
      if (over) {
        ms.__status = {
          over: true,
          winner: over.winner === 'draw' ? 'draw' : eng.seatOfSide(ms, over.winner),
          reason: over.reason, finalDiscs: over.finalDiscs,
        };
      } else {
        ms.__status = { over: true, winner: 'draw', reason: 'draw', finalDiscs: core.discCounts(ms.board) };
      }
      return;
    }
    if (rvIsLocal || ms.turnSeat === 'a') return; // 双人：两边都是人；vs：人类固定坐 a
    const bot = rvLocalBots[ms.turnSeat];
    const view = eng.buildView(ms, ms.turnSeat);
    let action;
    try { action = bot.onTurn(view.me, view.opponent, view.game); }
    catch { ms.__status = { over: true, winner: 'a', reason: 'error', finalDiscs: core.discCounts(ms.board) }; return; }
    const ok = action && actions.some((a) => eng.actionsEqual(a, action));
    if (!ok) { ms.__status = { over: true, winner: 'a', reason: 'illegal', finalDiscs: core.discCounts(ms.board) }; return; }
    const r = eng.stepAction(ms, ms.turnSeat, action);
    if (r) { ms.__status = r; return; }
  }
}
function rvSyncStateFromLocal() {
  const eng = window.ReversiEngine, core = window.ReversiRules;
  const ms = rvLocalMatchState;
  const status = ms.__status || { over: false, turns: ms.history.length };
  rvState = {
    ok: true, mode: rvIsLocal ? 'local' : 'vs', opponent: rvLocalOpponentName, seed: ms.seed,
    humanSeat: rvIsLocal ? null : 'a', botSeat: rvIsLocal ? null : 'b', blackSeat: ms.blackSeat,
    toMoveSeat: status.over ? null : ms.turnSeat,
    board: core.cloneBoard(ms.board),
    history: eng.cloneHistory(ms.history),
    counts: core.discCounts(ms.board),
    legalActions: status.over ? [] : eng.legalActionsForSeat(ms, ms.turnSeat),
    status: status.over
      ? { over: true, winner: status.winner, reason: status.reason, finalDiscs: status.finalDiscs, turns: ms.history.length }
      : { over: false, turns: ms.history.length },
  };
}

function rvBuildBoardCells() {
  const board = $('rvBoard'); board.innerHTML = '';
  for (let y = RV_H - 1; y >= 0; y--) for (let x = 0; x < RV_W; x++) {
    const cell = document.createElement('div');
    cell.className = 'rv-cell' + ((x + y) % 2 ? ' alt' : '');
    cell.dataset.x = x; cell.dataset.y = y;
    cell.addEventListener('click', () => rvOnCellClick(x, y));
    board.appendChild(cell);
  }
}
function rvCellAt(x, y) { return document.querySelector(`#rvBoard .rv-cell[data-x="${x}"][data-y="${y}"]`); }

function rvCanAct() {
  return !!rvState && !rvBusy && !rvState.status.over && rvIsHumanSeat(rvState.toMoveSeat);
}
function rvRenderBoardOnly(board, step) {
  document.querySelectorAll('#rvBoard .rv-cell').forEach((c) => { c.classList.remove('last', 'rv-hint'); c.innerHTML = ''; });
  if (!board) return;
  for (let x = 0; x < RV_W; x++) for (let y = 0; y < RV_H; y++) {
    const cell = board[x][y];
    if (!cell) continue;
    const el = rvCellAt(x, y);
    if (!el) continue;
    const disc = document.createElement('div');
    disc.className = 'rv-disc ' + cell;
    if (step && !step.pass && step.action) {
      const [ax, ay] = step.action.at;
      if (ax === x && ay === y) disc.classList.add('rv-drop');
      if ((step.flipped || []).some((p) => p[0] === x && p[1] === y)) disc.classList.add('rv-flipped');
    }
    el.appendChild(disc);
  }
}
function rvPaintAffordances(step) {
  if (!rvState) return;
  if (step && !step.pass && step.action) {
    const [x, y] = step.action.at;
    rvCellAt(x, y)?.classList.add('last');
  }
  if (rvCanAct()) {
    for (const a of rvState.legalActions) rvCellAt(a.at[0], a.at[1])?.classList.add('rv-hint');
  }
}
function rvLastStep() {
  if (!rvState || !rvState.history.length) return null;
  return [...rvState.history].reverse().find((h) => !h.pass && h.action) || null;
}
function rvRenderBoard() {
  const step = rvState ? rvLastStep() : null;
  // 未开局时展示标准初始棋盘（白 d4/e5、黑 e4/d5），与右侧 2:2 的子数一致。
  const board = rvState ? rvState.board : (window.ReversiRules ? window.ReversiRules.initBoard() : null);
  rvRenderBoardOnly(board, step);
  rvPaintAffordances(step);
}
function rvRenderSideInfo() {
  if (!rvState) {
    $('rvBlackCount').textContent = 2; $('rvWhiteCount').textContent = 2;
    $('rvBlackName').innerHTML = '<span class="side-label">黑方</span>';
    $('rvWhiteName').innerHTML = '<span class="side-label">白方</span>';
    $('rvBlackCard').classList.remove('active'); $('rvWhiteCard').classList.remove('active');
    $('rvTurnNo').textContent = 0; $('rvToMove').textContent = '—';
    return;
  }
  $('rvBlackCount').textContent = rvState.counts.black;
  $('rvWhiteCount').textContent = rvState.counts.white;
  const cardName = (color) => {
    const label = `<span class="side-label">${RV_SIDE_LABEL[color]}</span>`;
    const seat = color === 'black' ? rvState.blackSeat : rvOtherSeat(rvState.blackSeat);
    const owner = rvSeatName(seat);
    const isMe = !rvIsLocal && seat === rvState.humanSeat;
    return `${label}<span class="side-owner${isMe ? ' me' : ''}">${esc(owner)}</span>`;
  };
  $('rvBlackName').innerHTML = cardName('black');
  $('rvWhiteName').innerHTML = cardName('white');
  const activeColor = !rvState.status.over && rvState.toMoveSeat ? rvSeatColor(rvState.toMoveSeat) : null;
  $('rvBlackCard').classList.toggle('active', activeColor === 'black');
  $('rvWhiteCard').classList.toggle('active', activeColor === 'white');
  $('rvTurnNo').textContent = rvState.history.filter((h) => !h.pass).length;
  $('rvToMove').textContent = rvState.status.over ? '—' : `${rvSeatName(rvState.toMoveSeat)}（${rvSideLabel(rvState.toMoveSeat)}）`;
}
function rvRenderMoveList() {
  const ol = $('rvMoveList');
  if (!rvState) { ol.innerHTML = ''; return; }
  ol.innerHTML = rvState.history.map((h) => `<li>${esc(rvActionText(h, rvSeatName))}</li>`).join('');
  ol.scrollTop = ol.scrollHeight;
}
function rvRenderStatus() {
  const banner = $('rvResultBanner');
  const status = $('rvStatusLine');
  status.className = 'status-line';
  if (!rvState) {
    banner.className = 'result-banner hidden';
    status.textContent = '选择对手，点击「开始对局」试玩';
    $('rvPlyIndicator').textContent = '—';
    return;
  }
  if (rvState.status.over) {
    const st = rvState.status;
    const reason = RV_REASON_LABEL[st.reason] || st.reason;
    const iWon = !rvIsLocal && st.winner === rvState.humanSeat;
    banner.className = 'result-banner ' + (st.winner === 'draw' ? '' : (rvIsLocal || iWon ? 'win' : ''));
    banner.innerHTML = st.winner === 'draw'
      ? `和棋<small>${esc(reason)} · 黑 ${st.finalDiscs.black} : 白 ${st.finalDiscs.white}</small>`
      : `🏆 ${esc(rvSeatName(st.winner))} 获胜！<small>${esc(reason)} · 黑 ${st.finalDiscs.black} : 白 ${st.finalDiscs.white}</small>`;
    status.textContent = `对局结束 · 共 ${st.turns} 手`;
  } else {
    banner.className = 'result-banner hidden';
    status.textContent = `轮到 ${rvSeatName(rvState.toMoveSeat)}（${rvSideLabel(rvState.toMoveSeat)}）`;
  }
  $('rvPlyIndicator').textContent = rvState.history.filter((h) => !h.pass).length ? `第 ${rvState.history.filter((h) => !h.pass).length} 手` : '—';
}

// ---- 试玩终局动效（全屏弹层 + 撒彩带；复用壳 .result-pop/.confetti-box）----
function rvShowResult() {
  if (!rvState || !rvState.status.over) return;
  const st = rvState.status;
  const reason = RV_REASON_LABEL[st.reason] || st.reason || '';
  const turns = st.turns != null ? st.turns : rvState.history.length;
  const draw = st.winner === 'draw';
  let win;
  if (rvIsLocal) {
    win = !draw;
    $('rvRpEmoji').textContent = draw ? '🤝' : '🏆';
    $('rvRpTitle').textContent = draw ? '和棋' : `${rvSeatName(st.winner)} 获胜！`;
    $('rvRpSub').textContent = `${reason} · 黑 ${st.finalDiscs.black} : 白 ${st.finalDiscs.white} · 共 ${turns} 手`;
  } else {
    win = st.winner === rvState.humanSeat;
    $('rvRpEmoji').textContent = draw ? '🤝' : (win ? '🎉' : '🌊');
    $('rvRpTitle').textContent = draw ? '和棋' : (win ? '胜利！' : '惜败');
    $('rvRpSub').textContent = `${reason} · 黑 ${st.finalDiscs.black} : 白 ${st.finalDiscs.white} · 共 ${turns} 手 · 对手「${rvState.opponent || ''}」`;
  }
  $('rvResultPop').className = 'result-pop ' + (draw ? 'draw' : (win ? 'win' : 'loss'));
  const box = $('rvConfettiBox'); box.innerHTML = '';
  if (win) {
    const glyphs = ['🎉', '✨', '⚫', '⚪', '⭐', '🏆', '🟢'];
    for (let i = 0; i < 26; i++) {
      const s = document.createElement('span');
      s.className = 'confetti'; s.textContent = glyphs[i % glyphs.length];
      s.style.left = Math.random() * 100 + '%';
      s.style.fontSize = (14 + Math.random() * 16) + 'px';
      s.style.animationDuration = (2.2 + Math.random() * 1.8) + 's';
      s.style.animationDelay = (Math.random() * 0.7) + 's';
      box.appendChild(s);
    }
  }
  openModal('rvResultOverlay');
}
function rvMaybeShowResult() {
  if (rvState && rvState.status.over && !rvResultShown) {
    rvResultShown = true;
    setTimeout(rvShowResult, 420);
  }
}
$('rvRpAgain').addEventListener('click', () => { closeModal('rvResultOverlay'); rvStartPlay(rvIsLocal); });
$('rvRpClose').addEventListener('click', () => closeModal('rvResultOverlay'));

function rvRenderAll() {
  rvRenderBoard();
  rvRenderSideInfo();
  rvRenderMoveList();
  rvRenderStatus();
  rvMaybeShowResult();
}

async function rvStartPlay(local) {
  rvIsLocal = local;
  rvResultShown = false;
  rvBusy = false;

  if (local) {
    rvOpponentSpec = null; rvLocalOpponentName = null; rvLocalBots = null;
    rvLocalNames = { p1: $('rvP1Name').value.trim() || '玩家1', p2: $('rvP2Name').value.trim() || '玩家2' };
    rvLocalMatchState = window.ReversiEngine.initMatchState(rvNewSeed(), { blackSeat: 'a' });
    rvLocalRunUntilHumanOrEnd();
    rvSyncStateFromLocal();
    rvRenderAll();
    return;
  }

  const val = $('rvOppSel').value || '';
  if (!val) { toast('请选择对手'); return; }
  const [kind, idStr] = val.split(':');
  const blackSeat = $('rvMySide').value === 'white' ? 'b' : 'a';

  if (kind === 'training') {
    const trainer = window.ReversiBuiltins.findBuiltin(idStr);
    if (!trainer) { toast('内置对手加载失败'); return; }
    rvOpponentSpec = null; rvLocalOpponentName = trainer.name; rvLocalBots = { b: trainer };
    rvLocalMatchState = window.ReversiEngine.initMatchState(rvNewSeed(), { blackSeat });
    rvLocalRunUntilHumanOrEnd();
    rvSyncStateFromLocal();
    rvRenderAll();
    return;
  }

  // 挑战已发布的玩家棋手：脚本不可信，必须走服务器沙箱。
  rvLocalMatchState = null; rvLocalBots = null;
  rvOpponentSpec = { reversiId: +idStr };
  const body = Object.assign({ mode: 'vs', humanSeat: 'a', blackSeat, history: [] }, rvOpponentSpec);
  rvBusy = true;
  try {
    const r = await apiFetch('POST', '/api/games/reversi/play', body);
    if (!r.ok) { toast(r.error || '开局失败'); return; }
    rvState = r;
    rvRenderAll();
  } finally { rvBusy = false; }
}
$('rvStartPlayBtn').addEventListener('click', () => rvStartPlay(false));
$('rvStartLocalBtn').addEventListener('click', () => rvStartPlay(true));

async function rvSubmitAction(action) {
  if (!rvCanAct()) return;
  const seat = rvState.toMoveSeat;

  if (rvLocalMatchState) {
    rvBusy = true;
    try {
      try {
        const r = window.ReversiEngine.stepAction(rvLocalMatchState, rvLocalMatchState.turnSeat, action);
        if (r) rvLocalMatchState.__status = r;
      } catch (e) { toast('本地对局出错：' + (e && e.message || e)); return; }
      rvLocalRunUntilHumanOrEnd();
      rvSyncStateFromLocal();
    } finally { rvBusy = false; }
    rvRenderAll();
    return;
  }

  // 挑战玩家棋手：不可信对手脚本须走服务器沙箱。
  rvBusy = true;
  try {
    // 只回传真实落子；自动停一手由服务器重算补出。
    const history = rvState.history.filter((h) => !h.pass).map((h) => ({ seat: h.seat, action: { action: 'place', at: h.action.at.slice() } }));
    history.push({ seat, action });
    const body = { mode: 'vs', humanSeat: rvState.humanSeat, blackSeat: rvState.blackSeat, seed: rvState.seed, history };
    Object.assign(body, rvOpponentSpec);
    let r;
    try { r = await apiFetch('POST', '/api/games/reversi/play', body); }
    catch { r = { ok: false, error: '网络错误，请重试' }; }
    if (!r.ok) { toast(r.error || '落子失败'); rvRenderAll(); return; }
    rvState = r;
  } finally { rvBusy = false; }
  rvRenderAll();
}

function rvOnCellClick(x, y) {
  if (!rvCanAct()) return;
  const legal = rvState.legalActions.some((a) => a.action === 'place' && a.at[0] === x && a.at[1] === y);
  if (legal) rvSubmitAction({ action: 'place', at: [x, y] });
}

// ============================================================
// 插件注册
// ============================================================
Platform.registerGame({
  id: 'reversi',
  async init() {
    rvBuildBoardCells();
    rvRenderAll();
    await loadRvOpponents();
  },
  showTab: showRvTab,
  onShow() { showRvTab('rvplay'); },
  showMine() { showRvTab('rvmybot'); },
});
})();

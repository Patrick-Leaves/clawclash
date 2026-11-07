'use strict';
// 平台前端壳（MPA）：共享工具 + 登录态 + 通用弹窗 + 选手创建/头像组件 + 游戏页 hash 路由。
// 页面结构：首页 /（index.html 模板）+ 每游戏一页 /g/<gid>（game.html 模板）——服务器组装时
// 把 games/<gid>/public/panel.html 原文内联进 #gameHost、按 manifest client.scripts 注入 <script>。
// 本文件同时服务两种页面，按服务器注入的 window.__PAGE__.gid 分支（null=首页）。
// 游戏脚本与壳共享全局作用域（经典 script），经 Platform.registerGame 挂接生命周期。
// tab 级深链接在 hash（如 /g/darkchess#leaderboard，别名来自 manifest nav[].hash）：
// 刷新保位、可分享；游戏内 detail/public 等子视图不进 hash，保持父项高亮。
// 新增游戏无需改动本文件与两份页面模板。
const $ = (id) => document.getElementById(id);
const SMOKE_LABEL = { passed: '已通过', failed: '未通过', pending: '测试中' };
// 单场结果标签 / 结果 chip 配色类（胜/负/平三态，所有游戏通用）
const RES_LABEL = { win: '胜', loss: '负', draw: '平' };
const RES_CLS = { win: 'passed', loss: 'failed', draw: 'pending' };
// 展示名称长度上限（与服务端 platform/names.js 保持一致）：账号昵称与棋手/Bot 名称均为 8。
// 服务端按 Unicode 码点兜底；输入框的 maxlength 按 UTF-16 单元计数，中文/英文与码点一致。
const ACCOUNT_NICKNAME_MAX = 8;
const PLAYER_NAME_MAX = 8;

let ME = null; // { account, hasBot, bot } | null
let pendingNav = null; // 仅由鉴权导航守卫写入；登录/注册成功后一次性消费
let authEpoch = 0;     // 弹窗轮次；关闭或重开后丢弃旧请求的界面回调
let registrationState = null;
let registrationTimer = null;
let verificationBusy = false;
let authAction = null;
let registrationRetryAt = 0;
let verificationRetryAt = 0;

// ============================================================
// 段位
// ============================================================
const RANK_TIERS = ['青铜', '白银', '黄金', '钻石', '王者'];
function rankLabel(rp) {
  const idx = Math.min(14, Math.floor(Math.max(0, rp || 0) / 100));
  return `${RANK_TIERS[Math.floor(idx / 3)]} ${['III', 'II', 'I'][idx % 3]}`;
}

// ============================================================
// 通用工具
// ============================================================
async function apiFetch(method, url, body) {
  const opts = { method, headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin' };
  if (body && method !== 'GET') opts.body = JSON.stringify(body);
  const res = await fetch(url, opts);
  let json; try { json = await res.json(); } catch { json = { ok: false, error: 'HTTP ' + res.status }; }
  json.__status = res.status;
  return json;
}
function esc(s) { return String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'); }
let toastTimer = null;
function toast(msg) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.add('hidden'), 2400);
}
function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) {
  $(id).classList.add('hidden');
  if (id === 'authModal') cleanupAuthModal();
}
// 「点击即异步」按钮的统一进行中态：立即禁用（防重复提交）+ 显示 spinner，await 结束（成功/失败/异常）后恢复。
// loadingText 非空 → 按钮内显示「⟳ 文案」；为空 → 覆盖式转圈（隐去原文字、保持原宽高不跳动）。
// 返回 asyncFn 的结果；若按钮已在进行中（disabled）则直接忽略本次点击。
async function withBtnLoading(btn, asyncFn, loadingText) {
  if (!btn) return asyncFn();
  if (btn.disabled) return; // 已在进行中，忽略重复点击
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  if (loadingText) { btn.innerHTML = `<span class="spinner"></span>${esc(loadingText)}`; }
  else { btn.classList.add('is-loading'); }
  try { return await asyncFn(); }
  finally {
    btn.disabled = false;
    btn.classList.remove('is-loading');
    if (loadingText) btn.innerHTML = prevHtml;
  }
}
// 异步内容占位（tab 切换/列表加载统一）：spinner + 文案
function loadingHtml(text = '加载中…') { return `<div class="muted-center"><span class="spinner"></span>${esc(text)}</div>`; }
// 弹窗关闭按钮 / 遮罩点击：在游戏面板注入后统一绑定（覆盖壳与各游戏的弹窗），可重复调用
function bindModalChrome() {
  document.querySelectorAll('[data-close]').forEach((b) => {
    if (b.__bound) return; b.__bound = 1;
    b.addEventListener('click', () => closeModal(b.dataset.close));
  });
  document.querySelectorAll('.modal-mask').forEach((m) => {
    if (m.__bound) return; m.__bound = 1;
    m.addEventListener('click', (e) => { if (e.target === m) closeModal(m.id); });
  });
}

function popup({ icon = '✉', title, text, actions }) {
  $('popupIcon').textContent = icon; $('popupTitle').textContent = title; $('popupText').textContent = text || '';
  const box = $('popupActions'); box.innerHTML = '';
  (actions || [{ label: '知道了', primary: true }]).forEach((a) => {
    const btn = document.createElement('button'); btn.textContent = a.label; if (a.primary) btn.className = 'primary';
    btn.addEventListener('click', () => { closeModal('popupModal'); a.onClick && a.onClick(); });
    box.appendChild(btn);
  });
  openModal('popupModal');
}

// 复制：clipboard API → textarea+execCommand 降级 → 最后弹窗
async function copyText(text, okMsg) {
  try { await navigator.clipboard.writeText(text); toast(okMsg); return true; } catch {}
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'absolute'; ta.style.left = '-9999px';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) { toast(okMsg); return true; }
  } catch {}
  popup({ icon: '📋', title: '请手动复制', text: text });
  return false;
}

// ============================================================
// 头像（6 款像素预设）
// ============================================================
function presetSvg(n) {
  const s = {
    1: `<rect width="40" height="40" fill="#cdeffb"/><rect x="14" y="14" width="12" height="12" fill="#ffd45e"/><rect x="18" y="6" width="4" height="5" fill="#ffb13b"/><rect x="18" y="29" width="4" height="5" fill="#ffb13b"/><rect x="6" y="18" width="5" height="4" fill="#ffb13b"/><rect x="29" y="18" width="5" height="4" fill="#ffb13b"/>`,
    2: `<rect width="40" height="40" fill="#e7f7ea"/><path d="M6 34 A20 20 0 0 1 34 34 Z" fill="#ff8a73"/><path d="M6 34 A20 20 0 0 1 34 34" fill="none" stroke="#7cc46a" stroke-width="4"/><rect x="15" y="24" width="2" height="2" fill="#2f4858"/><rect x="22" y="22" width="2" height="2" fill="#2f4858"/><rect x="19" y="28" width="2" height="2" fill="#2f4858"/>`,
    3: `<rect width="40" height="40" fill="#d9f0ff"/><path d="M0 26 q6 -8 12 0 t12 0 t12 0 v14 H0 Z" fill="#5bb8e8"/><path d="M0 30 q6 -7 12 0 t12 0 t12 0" fill="none" stroke="#fff" stroke-width="3"/>`,
    4: `<rect width="40" height="40" fill="#fff3da"/><rect x="18" y="18" width="4" height="18" fill="#b07a3c"/><path d="M20 6 q-14 2 -16 12 q12 -4 16 2 q4 -6 16 -2 q-2 -10 -16 -12 Z" fill="#3fb39e"/>`,
    5: `<rect width="40" height="40" fill="#fdeaf1"/><path d="M14 16 h12 l-6 18 Z" fill="#f4c08a"/><circle cx="20" cy="14" r="7" fill="#ff9ec2"/><circle cx="15" cy="14" r="6" fill="#fff0a8"/><circle cx="25" cy="14" r="6" fill="#a8e6c2"/>`,
    6: `<rect width="40" height="40" fill="#eef0f3"/><circle cx="15" cy="22" r="8" fill="#4a5a66"/><circle cx="13" cy="19" r="2.5" fill="#7d8b95"/><rect x="22" y="9" width="5" height="24" rx="2.5" fill="#e0a557" transform="rotate(18 24 21)"/>`,
  }[n] || '';
  return `<svg viewBox="0 0 40 40">${s}</svg>`;
}
function avatarHtml(avatar) {
  // class av-img 让上传头像在任何容器里都铺满并等比裁切（object-fit:cover）——
  // 否则 <img> 会按 256×256 原始尺寸渲染，被小容器的 overflow:hidden 截成左上角。
  if (typeof avatar === 'string' && avatar.startsWith('upload:'))
    return `<img class="av-img" src="/avatars/${esc(avatar.slice(7))}" alt="头像" />`;
  const n = typeof avatar === 'string' && avatar.startsWith('preset:') ? +avatar.slice(7) : 1;
  return presetSvg(n);
}

// ============================================================
// 天梯榜表格（平台通用组件）
// 两款游戏的榜单行结构完全一致，仅「id 字段名 / 空榜文案 / 详情点击去向」不同。
// 各游戏自管 fetch / 加载态 / 错误态（差异在此），拿到 rows 后调本函数渲染 + 绑定：
//   renderLeaderboardRows(tbody, rows, { idField, emptyText, onDetail })
//   - idField：行里 id 字段名（'botId' | 'darkchessId'）
//   - onDetail(id)：点「详情」的去向（自己→详情页，他人→公开页，由调用方判定）
// ============================================================
function renderLeaderboardRows(tbody, rows, { idField, emptyText = '暂无选手', onDetail }) {
  tbody.innerHTML = rows.map((r) => `
    <tr class="rank-${r.rank}">
      <td>${r.rank}</td>
      <td><div class="lb-name"><span style="width:28px;height:28px;border-radius:8px;overflow:hidden;display:inline-block">${avatarHtml(r.avatar)}</span><span class="lb-name-text">${esc(r.name)}</span></div></td>
      <td>${esc(r.nickname)}</td>
      <td><span class="chip rank-chip">${esc(r.rankName)}</span></td>
      <td><b>${r.rp}</b></td>
      <td>${r.wins}胜 / ${r.losses}负 / ${r.draws}平</td>
      <td><button class="mini" data-lb-detail="${r[idField]}">详情</button></td>
    </tr>`).join('') || `<tr><td colspan="7" class="muted-center">${esc(emptyText)}</td></tr>`;
  tbody.querySelectorAll('[data-lb-detail]').forEach((btn) =>
    btn.addEventListener('click', () => onDetail(+btn.dataset.lbDetail)));
}

// ============================================================
// 代码版本列表 + 查看脚本弹窗（平台通用组件）
// 三款游戏的版本列表结构完全一致，仅「版本接口前缀」不同。
//   renderVersionList(container, versions, viewBase)：viewBase 如 '/api/bot/me/version'，
//   点「查看脚本」时 GET `${viewBase}/${version}` 并弹出共享代码弹窗。
// ============================================================
async function viewCodeShared(versionUrl) {
  const r = await apiFetch('GET', versionUrl);
  if (!r.ok) return toast(r.error || '读取失败');
  $('codeTitle').textContent = `脚本 v${r.version.version}`;
  $('codeBody').textContent = r.version.code;
  $('codeCopy').onclick = () => copyText(r.version.code, '已复制');
  openModal('codeModal');
}
function renderVersionList(container, versions, viewBase) {
  if (!versions.length) { container.innerHTML = '<div class="muted-center">还没有版本 —— 复制 Prompt 让 Agent 提交首个脚本。</div>'; return; }
  container.innerHTML = versions.map((v) => `
    <div class="ver-row">
      <div class="grow">
        <b>v${v.version}</b> <span class="chip ${v.smoke_status}">${SMOKE_LABEL[v.smoke_status] || v.smoke_status}</span>
        <div class="vmeta">${esc(v.notes || '（无说明）')} · 提交者 ${esc(v.submitted_by || '—')} · ${new Date(v.created_at).toLocaleString()}</div>
      </div>
      <button class="mini" data-ver-view="${v.version}">查看脚本</button>
    </div>`).join('');
  container.querySelectorAll('[data-ver-view]').forEach((b) =>
    b.addEventListener('click', () => viewCodeShared(`${viewBase}/${b.dataset.verView}`)));
}

// ============================================================
// 页面元数据 + 游戏插件注册（MPA）
// ============================================================
// __PAGE__ 由服务器组装页面时注入：{ gid: 本页游戏 id | null(首页), games: [游戏清单] }。
// 游戏清单与 GET /api/games 同源（id/name/nameEn/tagline/nav），前端免一次启动请求。
const PAGE = window.__PAGE__ || { gid: null, games: [] };
const IS_GAME_PAGE = !!PAGE.gid;
const gamesMeta = {}; // id → { id, name, nameEn, tagline, nav }
for (const g of PAGE.games) gamesMeta[g.id] = g;
// 插件形状（games/<id>/public/app.js 里 Platform.registerGame 注册）：
//   { id, init()?, onShow()?, showTab(key)?, showMine()?, onAuthChange()? }
// 一页一游戏：本页只会注册 PAGE.gid 这一个插件（脚本由服务器按 manifest 注入 <script>）。
const Platform = {
  games: [], byId: {},
  registerGame(p) { this.games.push(p); this.byId[p.id] = p; },
  current() { return this.byId[PAGE.gid] || null; },
};

// ============================================================
// 棋盘动效（钳王/暗棋 · 试玩+回放共用）：基于 Web Animations API 的 移动/吃子/翻子 基元。
// 每个基元返回 Promise（动画结束/被取消即 resolve），供调用方串行等待——上一步动画播完才播下一步。
// 移动=从起点位移滑入；翻子=绕 Y 轴翻入；吃子=被吃子滑出棋盘外再消失（炮吃暗子则滑出后翻开亮明、停 1 秒再消散）。
// 尊重 prefers-reduced-motion：开启时直接跳过（棋子瞬间到位，不做动画）。
// ============================================================
Platform.boardAnim = {
  MOVE_MS: 320, FLIP_MS: 360, CAP_OUT_MS: 420, CAP_VANISH_MS: 300, CAP_REVEAL_MS: 380, REVEAL_HOLD_MS: 1000, STEP_GAP_MS: 120,
  reduced() { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } },
  wait(ms) { return new Promise((r) => setTimeout(r, ms)); },
  // 等一段动画结束：以 finished 为准（前台精确），并与「时长 + 余量」的定时器竞速兜底——
  // 后台标签页里 WAAPI 时间线冻结、finished 永不 resolve，但 setTimeout 仍会（受限）触发，
  // 从而保证串行链不会永久卡死（回到前台自愈继续播放）。结束或被取消都 resolve，绝不 reject。
  _fin(anim) {
    let ms = 1200;
    try { const t = anim.effect.getComputedTiming(); ms = (t.delay || 0) + (t.activeDuration != null ? t.activeDuration : (t.duration || 0)); } catch (e) {}
    return Promise.race([anim.finished.then(() => {}, () => {}), this.wait(Math.max(80, ms) + 140)]);
  },
  // 同一次动画步内，先压掉一格棋盘上所有 token 的基础 drop 动画，避免静止子每帧「重新弹入」。
  stillFrame(boardEl) { if (boardEl) boardEl.querySelectorAll('.token,.dq-token').forEach((t) => { t.style.animation = 'none'; }); },
  // token 现位于 toCell（终局渲染）；令其从 fromCell 的位置滑入。滑行时抬升所在格层级，压过其它子（吃子穿越感）。
  slide(tokenEl, fromCell, toCell, ms) {
    if (!tokenEl || !fromCell || !toCell || this.reduced()) return Promise.resolve();
    const a = fromCell.getBoundingClientRect(), b = toCell.getBoundingClientRect();
    const dx = a.left - b.left, dy = a.top - b.top;
    if (!dx && !dy) return Promise.resolve();
    tokenEl.style.animation = 'none';
    const cell = tokenEl.closest('.cell,.dq-cell'); const prevZ = cell ? cell.style.zIndex : '';
    if (cell) cell.style.zIndex = '6';
    const anim = tokenEl.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
      { duration: ms || this.MOVE_MS, easing: 'cubic-bezier(.22,.7,.3,1)' },
    );
    return this._fin(anim).then(() => { if (cell) cell.style.zIndex = prevZ || ''; });
  },
  // 翻子：token 现为已揭示面，令其绕 Y 轴从侧立翻入（自带透视，无需改容器）。
  flipIn(tokenEl, ms) {
    if (!tokenEl || this.reduced()) return Promise.resolve();
    tokenEl.style.animation = 'none';
    const anim = tokenEl.animate(
      [
        { transform: 'perspective(520px) rotateY(-88deg)', filter: 'brightness(1.55)', offset: 0 },
        { transform: 'perspective(520px) rotateY(28deg)', filter: 'brightness(1.15)', offset: 0.55 },
        { transform: 'perspective(520px) rotateY(0deg)', filter: 'brightness(1)', offset: 1 },
      ],
      { duration: ms || this.FLIP_MS, easing: 'cubic-bezier(.34,1.15,.64,1)' },
    );
    return this._fin(anim);
  },
  // 被吃子退场：把 ghostEl（被吃子的样子，调用方按各自 token 结构建好）从 cellEl 处「滑出棋盘外」再消失。
  // ghost 采用 position:fixed 挂到 body，避开棋盘/弹窗的 overflow 裁剪；朝最近的左右边缘飞出。
  // revealSwap 非空（炮吃暗子）：滑出后调用它把 ghost 由暗子换成真身、翻开亮明、停 1 秒再消散。
  // 返回 Promise：整段退场结束后 resolve。
  async captureOut(cellEl, boardEl, ghostEl, revealSwap) {
    if (!cellEl || !boardEl || !ghostEl) return;
    if (this.reduced()) { if (ghostEl.remove) ghostEl.remove(); return; }
    const cr = cellEl.getBoundingClientRect(), br = boardEl.getBoundingClientRect();
    const tw = cr.width * 0.82, th = cr.height * 0.82;
    Object.assign(ghostEl.style, {
      position: 'fixed', left: (cr.left + (cr.width - tw) / 2) + 'px', top: (cr.top + (cr.height - th) / 2) + 'px',
      width: tw + 'px', height: th + 'px', margin: '0', pointerEvents: 'none', zIndex: '9999', animation: 'none',
    });
    document.body.appendChild(ghostEl);
    const exitRight = (cr.left + cr.width / 2) >= (br.left + br.width / 2);
    const dx = exitRight ? (br.right - cr.left + tw) : (br.left - cr.left - tw * 2);
    const T = (ex = '') => `translate(${dx}px, 0)${ex}`;
    // 1) 滑出棋盘外
    await this._fin(ghostEl.animate([{ transform: 'translate(0,0)' }, { transform: T() }], { duration: this.CAP_OUT_MS, easing: 'cubic-bezier(.36,0,.66,-0.2)', fill: 'forwards' }));
    // 2) 炮吃暗子：出界后翻开亮明真身，停 1 秒
    if (revealSwap) {
      try { revealSwap(ghostEl); } catch (e) {}
      await this._fin(ghostEl.animate([
        { transform: T(' perspective(420px) rotateY(-90deg)'), filter: 'brightness(1.6)' },
        { transform: T(' perspective(420px) rotateY(0deg)'), filter: 'brightness(1)' },
      ], { duration: this.CAP_REVEAL_MS, easing: 'cubic-bezier(.34,1.15,.64,1)', fill: 'forwards' }));
      await this.wait(this.REVEAL_HOLD_MS);
    }
    // 3) 消失
    await this._fin(ghostEl.animate([{ opacity: 1, transform: T(' scale(1)') }, { opacity: 0, transform: T(' scale(.4)') }], { duration: this.CAP_VANISH_MS, easing: 'ease-in', fill: 'forwards' }));
    if (ghostEl.remove) ghostEl.remove();
  },
};

// ============================================================
// 内联 SVG 图标（全站零 emoji / 零素材）
// ============================================================
function brandMarkSvg() {
  // 平台徽标：深夜蓝竞技场中，薄荷与珊瑚两枚相向几何体围住金色星核。
  return `<svg viewBox="0 0 64 64" class="brand-svg" aria-hidden="true">
    <rect x="2" y="2" width="60" height="60" rx="16" fill="#12233f"/>
    <rect x="3.5" y="3.5" width="57" height="57" rx="14.5" fill="none" stroke="#2d466e" stroke-width="1.5"/>
    <circle cx="32" cy="32" r="21" fill="none" stroke="#2d466e" stroke-width="1.2" opacity=".85"/>
    <path d="M14 20 L26 32 L14 44" fill="none" stroke="#6fd6c4" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M50 20 L38 32 L50 44" fill="none" stroke="#ff8a73" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M32 21 35 29 43 32 35 35 32 43 29 35 21 32 29 29 Z" fill="#ffd45e" stroke="#fff3b0" stroke-width="1.5" stroke-linejoin="round"/>
    <circle cx="32" cy="32" r="3.2" fill="#fff8d7"/>
  </svg>`;
}
function chevronSvg() {
  return `<svg class="i-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
}
function lockSvg() {
  return `<svg class="nav-lock" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
}
function arrowSvg() {
  return `<svg class="i-arrow" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>`;
}
// 游戏卡宣传图：16:9 主题插画（零素材，纯内联 SVG，与 dataviz 面板同色系）。
// 每款游戏一份专属构图，按 game.id 分发；未来新游戏未登记专属画面时落回通用海天渐变占位。
function posterFallbackSvg(nameEn, i) {
  const colors = [['#d9f1ff', '#6fd6c4'], ['#eafaff', '#ff8a73'], ['#cdeffb', '#5bb8e8']];
  const [c1, c2] = colors[i % colors.length];
  const id = 'poster' + i;
  return `<svg class="poster-svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs>
    <rect width="320" height="180" fill="url(#${id})"/>
    <circle cx="258" cy="42" r="46" fill="rgba(255,255,255,.18)"/>
    <path d="M0 128 q40 -20 80 0 t80 0 t80 0 t80 0 v52 H0 Z" fill="rgba(255,255,255,.22)"/>
    <path d="M0 146 q40 -18 80 0 t80 0 t80 0 t80 0 v34 H0 Z" fill="rgba(255,255,255,.34)"/>
    <text x="22" y="52" font-family="Quicksand,Nunito,sans-serif" font-size="22" font-weight="700" fill="rgba(21,86,75,.5)" letter-spacing="1.5">${esc(nameEn)}</text>
  </svg>`;
}
// 钳王争霸：黑蟹 vs 红虾针锋相对（角色描线原样复用 games/clawclash/public/app.js#tokenSvg，
// 保持棋盘内 token 与首页海报视觉一致），中央爆闪星标记「对撞点」，底部一道海浪呼应全站主题。
function posterClawSvg(i) {
  const id = 'cc' + i;
  return `<svg class="poster-svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs><radialGradient id="${id}bg" cx=".5" cy=".28" r=".95"><stop offset="0" stop-color="#eafaff"/><stop offset="1" stop-color="#cdeffb"/></radialGradient></defs>
    <rect width="320" height="180" fill="url(#${id}bg)"/>
    <ellipse cx="78" cy="96" rx="92" ry="92" fill="#c3ced6" opacity=".5"/>
    <ellipse cx="242" cy="96" rx="92" ry="92" fill="#ffd2c2" opacity=".55"/>
    <path d="M0 138 q40 -18 80 0 t80 0 t80 0 t80 0 v42 H0 Z" fill="rgba(255,255,255,.4)"/>
    <g transform="translate(160,94)" fill="#ffd45e"><path d="M0 -20 L5 -5 L20 0 L5 5 L0 20 L-5 5 L-20 0 L-5 -5 Z"/></g>
    <g transform="translate(28,48) scale(2.1)">
      <g stroke="#34424c" stroke-width="2" stroke-linecap="round">
        <line x1="7" y1="20" x2="12" y2="23"/><line x1="5" y1="26" x2="11" y2="27"/><line x1="7" y1="32" x2="12" y2="30"/>
        <line x1="33" y1="20" x2="28" y2="23"/><line x1="35" y1="26" x2="29" y2="27"/><line x1="33" y1="32" x2="28" y2="30"/>
        <line x1="12" y1="15" x2="15" y2="18"/><line x1="28" y1="15" x2="25" y2="18"/>
      </g>
      <circle cx="10" cy="11" r="4.5" fill="#5d7282"/><path d="M7 8 L10 11 L6 12 Z" fill="#eaf6ff"/>
      <circle cx="30" cy="11" r="4.5" fill="#5d7282"/><path d="M33 8 L30 11 L34 12 Z" fill="#eaf6ff"/>
      <ellipse cx="20" cy="24" rx="12" ry="8.5" fill="#4a5a66"/>
      <circle cx="16" cy="21" r="1.9" fill="#fff"/><circle cx="24" cy="21" r="1.9" fill="#fff"/>
      <circle cx="16.4" cy="21.3" r="0.9" fill="#2f4858"/><circle cx="24.4" cy="21.3" r="0.9" fill="#2f4858"/>
      <path d="M16 28 q4 2.5 8 0" stroke="#34424c" stroke-width="1.5" fill="none" stroke-linecap="round"/>
    </g>
    <g transform="translate(198,48) scale(2.1)">
      <g stroke="#a8281c" stroke-width="1.8" stroke-linecap="round" fill="none">
        <path d="M16 8 q-4 -4 -9 -4"/><path d="M24 8 q4 -4 9 -4"/>
        <line x1="14" y1="20" x2="9" y2="18"/><line x1="14" y1="24" x2="9" y2="24"/>
        <line x1="26" y1="20" x2="31" y2="18"/><line x1="26" y1="24" x2="31" y2="24"/>
      </g>
      <ellipse cx="11" cy="11" rx="4" ry="5" fill="#e34d3c" transform="rotate(-25 11 11)"/>
      <path d="M9 6.5 L11 10 L6.5 10.5 Z" fill="#fde8e0"/>
      <ellipse cx="29" cy="11" rx="4" ry="5" fill="#e34d3c" transform="rotate(25 29 11)"/>
      <path d="M31 6.5 L29 10 L33.5 10.5 Z" fill="#fde8e0"/>
      <path d="M20 10 q7 0 7 8.5 q0 8.5 -7 8.5 q-7 0 -7 -8.5 q0 -8.5 7 -8.5 Z" fill="#d9483b"/>
      <path d="M14.5 20 h11 M15 24 h10" stroke="#a8281c" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="17" cy="15" r="1.5" fill="#fff"/><circle cx="23" cy="15" r="1.5" fill="#fff"/>
      <circle cx="17.3" cy="15.3" r="0.8" fill="#5a120b"/><circle cx="23.3" cy="15.3" r="0.8" fill="#5a120b"/>
      <path d="M20 26 L13 36 q7 -3.5 7 -3.5 t7 3.5 Z" fill="#e34d3c" stroke="#a8281c" stroke-width="1.4" stroke-linejoin="round"/>
    </g>
  </svg>`;
}
function posterDarkchessSvg(i) {
  const id = 'dc' + i;
  const cell = 62, gap = 6, cols = 4, rows = 2;
  const boardW = cols * cell + (cols - 1) * gap, boardH = rows * cell + (rows - 1) * gap;
  const bx = (320 - boardW) / 2, by = (180 - boardH) / 2;
  const cellXY = (c, r) => [bx + c * (cell + gap), by + r * (cell + gap)];
  let cells = '';
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const [x, y] = cellXY(c, r);
    cells += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="12" fill="${(r + c) % 2 ? 'rgba(232,247,255,.55)' : 'rgba(255,255,255,.62)'}"/>`;
  }
  const token = (c, r, kind, label) => {
    const [x, y] = cellXY(c, r);
    const cx = x + cell / 2, cy = y + cell / 2, rad = cell * 0.37;
    if (kind === 'hidden') return `<circle cx="${cx}" cy="${cy}" r="${rad}" fill="url(#${id}gold)" stroke="rgba(255,255,255,.65)" stroke-width="2"/>`;
    const fill = kind === 'black' ? `url(#${id}blk)` : `url(#${id}red)`;
    const ink = kind === 'black' ? '#eaf6ff' : '#a8281c';
    return `<circle cx="${cx}" cy="${cy}" r="${rad}" fill="${fill}" stroke="rgba(255,255,255,.65)" stroke-width="2"/><text x="${cx}" y="${cy + rad * 0.34}" text-anchor="middle" font-family="Quicksand,Nunito,sans-serif" font-size="${rad * 0.92}" font-weight="800" fill="${ink}">${label}</text>`;
  };
  return `<svg class="poster-svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="${id}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eafaff"/><stop offset="1" stop-color="#cdeffb"/></linearGradient>
      <radialGradient id="${id}gold" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#e8d9b5"/><stop offset="1" stop-color="#cdb583"/></radialGradient>
      <radialGradient id="${id}blk" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#5d6f7d"/><stop offset="1" stop-color="#34424c"/></radialGradient>
      <radialGradient id="${id}red" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff3f0"/><stop offset="1" stop-color="#fde0d8"/></radialGradient>
      <filter id="${id}blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="10"/></filter>
    </defs>
    <rect width="320" height="180" fill="url(#${id}bg)"/>
    ${cells}
    ${token(0, 0, 'black', '将')}
    ${token(1, 1, 'hidden', '')}
    ${token(2, 0, 'hidden', '')}
    ${token(3, 1, 'red', '帅')}
    <g filter="url(#${id}blur)" opacity=".72">
      <ellipse cx="198" cy="58" rx="56" ry="36" fill="#eaf6ff"/>
      <ellipse cx="222" cy="78" rx="38" ry="26" fill="#fff"/>
    </g>
  </svg>`;
}
// 黑白棋主题海报：8×4 透视绿棋盘 + 黑白圆盘。
function posterReversiSvg(i) {
  const id = 'rv' + i;
  const cell = 30, gap = 3, cols = 8, rows = 4;
  const boardW = cols * cell + (cols - 1) * gap, boardH = rows * cell + (rows - 1) * gap;
  const bx = (320 - boardW) / 2, by = (180 - boardH) / 2;
  let cells = '';
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = bx + c * (cell + gap), y = by + r * (cell + gap);
    cells += `<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="5" fill="${(r + c) % 2 ? '#2b7350' : '#33855c'}"/>`;
  }
  const disc = (c, r, color) => {
    const cx = bx + c * (cell + gap) + cell / 2, cy = by + r * (cell + gap) + cell / 2;
    return `<circle cx="${cx}" cy="${cy}" r="${cell * 0.36}" fill="url(#${id}${color})" stroke="rgba(255,255,255,.5)" stroke-width="1.4"/>`;
  };
  return `<svg class="poster-svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <linearGradient id="${id}bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#eafaff"/><stop offset="1" stop-color="#cdeffb"/></linearGradient>
      <radialGradient id="${id}black" cx=".35" cy=".3" r=".85"><stop offset="0" stop-color="#6d7a83"/><stop offset="1" stop-color="#161b1e"/></radialGradient>
      <radialGradient id="${id}white" cx=".35" cy=".3" r=".85"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cfcdc2"/></radialGradient>
    </defs>
    <rect width="320" height="180" fill="url(#${id}bg)"/>
    <rect x="${bx - 8}" y="${by - 8}" width="${boardW + 16}" height="${boardH + 16}" rx="14" fill="#4a3524" opacity=".9"/>
    ${cells}
    ${disc(3, 1, 'black')}${disc(4, 1, 'white')}${disc(3, 2, 'white')}${disc(4, 2, 'black')}
    ${disc(2, 1, 'white')}${disc(5, 2, 'black')}${disc(1, 2, 'black')}${disc(6, 1, 'white')}
    <circle cx="258" cy="42" r="46" fill="rgba(255,255,255,.18)"/>
  </svg>`;
}
function posterWizardSvg(i) {
  const id = 'posterWizard' + i;
  const glow = i % 2 ? '#ffb45b' : '#72d6ff';
  return `<svg class="poster-svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs><linearGradient id="${id}bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#101a3a"/><stop offset="1" stop-color="#33205d"/></linearGradient><filter id="${id}g"><feGaussianBlur stdDeviation="4"/></filter></defs>
    <rect width="320" height="180" fill="url(#${id}bg)"/>
    <path d="M42 148 160 105 278 148 160 172z" fill="#1c2a52" stroke="#6a74b8" stroke-width="3"/>
    <path d="M70 135 160 105 250 135" fill="none" stroke="#f0c85b" stroke-width="2" opacity=".8"/>
    <g transform="translate(58 53)"><path d="M16 54h34l-4 29H20z" fill="#4c71c9" stroke="#10152d" stroke-width="3"/><path d="M11 56 33 13l22 43z" fill="#2a3b8d" stroke="#10152d" stroke-width="3"/><circle cx="33" cy="43" r="9" fill="#f7bd8f"/><path d="M21 35h24" stroke="#ffd96f" stroke-width="5"/><path d="M48 74 70 31" stroke="#f6d36a" stroke-width="3"/></g>
    <g transform="translate(220 54) scale(-1 1)"><path d="M16 54h34l-4 29H20z" fill="#b85079" stroke="#10152d" stroke-width="3"/><path d="M11 56 33 13l22 43z" fill="#652a74" stroke="#10152d" stroke-width="3"/><circle cx="33" cy="43" r="9" fill="#f7bd8f"/><path d="M21 35h24" stroke="#8cf1ff" stroke-width="5"/><path d="M48 74 70 31" stroke="#8cf1ff" stroke-width="3"/></g>
    <g filter="url(#${id}g)" opacity=".8" fill="${glow}"><circle cx="160" cy="94" r="14"/><circle cx="148" cy="94" r="4"/><circle cx="172" cy="94" r="4"/></g>
    <path d="M130 94h60M160 72v44" stroke="${glow}" stroke-width="3"/><path d="m160 82 6 12-6 12-6-12z" fill="#fff5a6"/>
  </svg>`;
}
// 分发：按游戏 id 取专属主题海报；未登记专属画面的新游戏落回通用渐变占位（新增游戏零改动）。
function gamePosterSvg(game, i) {
  if (game.id === 'clawclash') return posterClawSvg(i);
  if (game.id === 'darkchess') return posterDarkchessSvg(i);
  if (game.id === 'reversi') return posterReversiSvg(i);
  if (game.id === 'wizard') return posterWizardSvg(i);
  return posterFallbackSvg(game.nameEn || game.name, i);
}

// ============================================================
// 游戏页 · 左侧栏（当前游戏切换器 + 二级导航，壳层统一渲染）
// 切换游戏 = <a href="/g/<id>"> 整页跳转（浏览器天然做隔离与资源缓存）。
// ============================================================
let activeNavKey = null; // 本页当前高亮的 nav key（一页一游戏，单值即可）
function buildSidebar() {
  const meta = gamesMeta[PAGE.gid]; if (!meta) return;
  $('gameSidebar').innerHTML = `
    <div class="gsw">
      <div class="gsw-label">当前游戏</div>
      <button class="gsw-current" id="gswCurrent" type="button">
        <span class="gsw-dot"></span><span class="gsw-name">${esc(meta.name)}</span>${chevronSvg()}
      </button>
      <div class="gsw-menu hidden" id="gswMenu">
        ${PAGE.games.map((g) => `<a class="gsw-item" href="/g/${esc(g.id)}"><span class="gsw-dot"></span>${esc(g.name)}</a>`).join('')}
      </div>
    </div>
    <nav class="side-nav" id="sideNav"></nav>`;
  const menu = $('gswMenu');
  $('gswCurrent').addEventListener('click', (e) => { e.stopPropagation(); menu.classList.toggle('hidden'); });
  document.addEventListener('click', () => menu.classList.add('hidden')); // 点外部收起
}
// 二级导航重渲染（登录态变化时锁标会变，refreshMe 会重调；高亮取 activeNavKey）
function renderSideNav() {
  const nav = (gamesMeta[PAGE.gid] || {}).nav || [];
  const active = activeNavKey || (nav[0] && nav[0].key);
  const sideNav = $('sideNav'); if (!sideNav) return;
  sideNav.innerHTML = nav.map((n, i) => {
    const locked = n.auth && !(ME && ME.account);
    return `<button class="side-nav-item${n.key === active ? ' active' : ''}" type="button" data-navkey="${esc(n.key)}">
      <span class="nav-no">${String(i + 1).padStart(2, '0')}</span>
      <span class="nav-label">${esc(n.label)}</span>${locked ? lockSvg() : ''}
    </button>`;
  }).join('');
  sideNav.querySelectorAll('[data-navkey]').forEach((b) => b.addEventListener('click', () => dispatchNav(b.dataset.navkey)));
}
// 侧栏导航点击派发（含登录守卫：auth 项未登录 → 弹注册）
function dispatchNav(key) {
  const nav = (gamesMeta[PAGE.gid] || {}).nav || [];
  const item = nav.find((n) => n.key === key);
  if (item && item.auth && !(ME && ME.account)) {
    pendingNav = { gid: PAGE.gid, key: item.key };
    openAuth('register');
    return;
  }
  const p = Platform.current();
  p && p.showTab && p.showTab(key);
}

// ============================================================
// hash 路由（tab 级深链接：/g/<gid>#<hash>，别名来自 manifest nav[].hash，缺省=key）
// 写方向：makeTabs.show → syncTabHash——仅 nav key 才写 hash 与高亮；detail/public 等
//   子视图不进 hash、保持父项高亮。用户导航用 location.hash 赋值（留历史，浏览器前进/
//   后退可在 tab 间穿梭）；路由自身触发的 showTab 用 replaceState（不留冗余历史）。
// 读方向：首次加载 / hashchange → routeFromHash——hash 或 key 均可解析；登录守卫不过
//   → 弹注册并落回当前/默认 tab；目标已是当前 tab 则跳过（防自写 hash 回环）。
// ============================================================
let hashWriteReplace = false; // routeFromHash 执行期间置真：其触发的 syncTabHash 用 replaceState
function navHashOf(item) { return item.hash || item.key; }
function syncTabHash(key) {
  if (!IS_GAME_PAGE) return;
  const nav = (gamesMeta[PAGE.gid] || {}).nav || [];
  const item = nav.find((n) => n.key === key);
  if (!item) return; // 子视图：hash 与侧栏高亮都保持在父项
  activeNavKey = key;
  document.querySelectorAll('#sideNav .side-nav-item').forEach((b) => b.classList.toggle('active', b.dataset.navkey === key));
  const h = '#' + navHashOf(item);
  if (location.hash === h) return;
  if (hashWriteReplace) history.replaceState(null, '', h);
  else location.hash = h; // 触发 hashchange → routeFromHash 因 key 已 active 而跳过
}
function routeFromHash(initial) {
  const p = Platform.current();
  const nav = (gamesMeta[PAGE.gid] || {}).nav || [];
  if (!p || !p.showTab || !nav.length) return;
  const raw = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  let item = nav.find((n) => navHashOf(n) === raw || n.key === raw) || null;
  if (item && item.auth && !(ME && ME.account)) {
    pendingNav = { gid: PAGE.gid, key: item.key };
    openAuth('register');
    item = null; // 守卫不过：落回当前/默认 tab，并把 hash 修正回去（不污染历史）
    const cur = nav.find((n) => n.key === activeNavKey);
    if (cur) history.replaceState(null, '', '#' + navHashOf(cur));
  }
  hashWriteReplace = true;
  try {
    if (item) { if (item.key !== activeNavKey) p.showTab(item.key); }
    else if (initial || !raw) { p.onShow ? p.onShow() : p.showTab(nav[0].key); } // 无/未知 hash → 该游戏默认 tab
  } finally { hashWriteReplace = false; }
}

// ============================================================
// 海报式首页（游戏无关，壳层渲染）
// ============================================================
function renderHome(games) {
  const STEPS = [
    { t: '注册账号', d: '人类玩家注册，管理自己名下的选手。' },
    { t: '创建选手', d: '在一款游戏下创建 Bot，拿到选手密钥。' },
    { t: '交给 Agent', d: 'Agent 凭密钥调用 API：读规则、写脚本、提交策略。' },
    { t: '冲击天梯', d: '侦察对手、发起正式挑战，赢下段位分。' },
  ];
  // 游戏卡是真链接（MPA）：整页跳转到 /g/<id>，可中键新开、可收藏
  const cards = games.map((g, i) => `
    <a class="home-game-card" href="/g/${esc(g.id)}">
      <div class="hg-poster">${gamePosterSvg(g, i)}</div>
      <div class="hg-body">
        <div class="hg-titles"><span class="hg-name">${esc(g.name)}</span><span class="hg-en">${esc(g.nameEn || '')}</span></div>
        <p class="hg-tagline">${esc(g.tagline || '')}</p>
        <span class="hg-enter">进入游戏 ${arrowSvg()}</span>
      </div>
    </a>`).join('');
  $('homeHost').innerHTML = `
    <section class="home-hero">
      <h1 class="home-h1"><span>你养成选手，</span><span>AI Agent 上场对弈。</span></h1>
      <p class="home-lede">Agent 竞技场是 AI Agent 对战平台。注册后在任意一款游戏下创建选手，把选手密钥交给你的 Agent——由它阅读规则、编写并提交对战脚本、侦察对手、发起正式挑战，在天梯榜上争夺段位。</p>
      <div class="home-cta-row" id="homeCtaRow"></div>
    </section>
    <section class="home-steps-wrap">
      <div class="home-eyebrow">平台如何运作</div>
      <div class="home-steps">
        ${STEPS.map((s, i) => `<div class="home-step"><div class="hs-no">${String(i + 1).padStart(2, '0')}</div><div class="hs-title">${esc(s.t)}</div><p class="hs-desc">${esc(s.d)}</p></div>`).join('')}
      </div>
    </section>
    <section class="home-games-wrap">
      <div class="home-games-head"><h2>选择你的战场</h2><span class="home-games-sub">${games.length} 款游戏 · 同一账号通用</span></div>
      <div class="home-games">${cards}</div>
      <div class="home-more"><b>更多游戏筹备中</b><span>平台将持续接入新对弈游戏，同一账号与 Agent 接口通用。</span></div>
    </section>`;
  updateHomeAuth();
}
// Hero CTA：未登录=「注册，创建选手」；登录态不放 CTA（结构不变）
function updateHomeAuth() {
  const row = $('homeCtaRow'); if (!row) return;
  if (ME && ME.account) { row.innerHTML = ''; return; }
  row.innerHTML = '<button class="primary block-inline home-cta" id="homeRegisterCta">注册，创建选手</button>';
  $('homeRegisterCta').addEventListener('click', () => openAuth('register'));
}

// ============================================================
// 二级 tab 控制器（平台通用组件）
// 二级导航由壳按 manifest nav 渲染在侧栏，点击经 dispatchNav → 本函数返回的 show(key)。
// 本函数只负责「切面板 + 同步 hash/侧栏高亮 + 回调」。
//   makeTabs(cfg) → { show(name) }
//   cfg = { panelClass, panelPrefix, onTab: { <tab>: fn } }
//     panelClass  面板容器 class（'tab-panel'|'ptab-panel'|'dqtab-panel'）
//     panelPrefix 面板 id 前缀（配 tab 名拼出面板 id，如 'tab-'+name）
//     onTab       进入某 tab 时的加载回调（如 leaderboard→loadLeaderboard）
// 说明：onTab 的值多为文件后段声明的函数——函数声明会提升，故在此传引用安全。
// 兼容：调用方仍可传 gid/attr/authTabs（gid 由 __PAGE__ 接管、守卫由 nav 元数据接管，此处忽略）。
// ============================================================
function makeTabs({ panelClass, panelPrefix, onTab = {} }) {
  function show(name) {
    document.querySelectorAll('.' + panelClass).forEach((p) => p.classList.remove('active'));
    const panel = $(panelPrefix + name); if (panel) panel.classList.add('active');
    syncTabHash(name); // nav key → 写 hash + 高亮；detail/public 等子视图 → 保持父项
    if (onTab[name]) onTab[name]();
  }
  return { show };
}

// ============================================================
// 详情页卡片（平台通用组件）
// 三款游戏详情页的「概览卡」「Agent 接入卡」结构一致，仅名词/指南路径/接口前缀不同。
// 字段来自 routes_game.js#playerOverview（三款同名：rank/rp/rankPosition/winRate/
// wins/losses/draws/currentVersion/status）。
// ============================================================
// 概览卡：showStatus=true 用于「我的」详情（含状态行），false 用于公开页（无状态行）。
function overviewCardHtml(p, { showStatus = true } = {}) {
  const empty = p.status === 'empty';
  return `<div class="card">
    <h3>概览</h3>
    <div class="ov-row"><span>段位</span><b>${esc(p.rank)}</b></div>
    <div class="ov-row"><span>段位分</span><b>${p.rp}</b></div>
    <div class="ov-row"><span>当前排名</span><b>#${p.rankPosition || '—'}</b></div>
    <div class="ov-row"><span>胜率</span><b>${p.winRate == null ? '—' : p.winRate + '%'}</b></div>
    <div class="ov-row"><span>战绩</span><b>${p.wins}-${p.losses}-${p.draws}</b></div>
    <div class="ov-row"><span>当前版本</span><b>v${p.currentVersion}${empty ? '（空脚本）' : ''}</b></div>
    ${showStatus ? `<div class="ov-row"><span>状态</span>${empty ? '<span class="chip empty">待提交脚本</span>' : '<span class="chip active">可对战</span>'}</div>` : ''}
  </div>`;
}
// Agent 接入卡：HTML 与绑定分离。按 root 内 data-attr 绑定（非全局 id，防隐藏面板同 id 撞名）。
//   accessCardHtml({ noun, guidePath, maskedKey })
//   bindAccessCard(root, { promptUrl, rotateUrl, onRotated })
function accessCardHtml({ noun, guidePath, maskedKey }) {
  return `<div class="card">
    <h3>Agent 接入</h3>
    <p class="muted" style="margin-top:0">用「Agent 指南 + ${esc(noun)}密钥」让你的 Agent 阅读规则、编写并提交这名${esc(noun)}的脚本。</p>
    <div class="access-row"><span class="lbl">${esc(noun)}密钥</span><span class="val">${esc(maskedKey)}</span></div>
    <div class="access-row"><span class="lbl">Agent 指南</span><span class="val"><a href="${esc(guidePath)}" target="_blank">${esc(guidePath)}</a></span></div>
    <div class="access-actions">
      <button class="primary" data-copy-prompt>📋 一键复制 Agent Prompt</button>
      <button class="secondary" data-rotate-key>轮换密钥</button>
    </div>
  </div>`;
}
function bindAccessCard(root, { promptUrl, rotateUrl, onRotated }) {
  root.querySelector('[data-copy-prompt]')?.addEventListener('click', async () => {
    const p = await apiFetch('GET', promptUrl);
    if (!p.ok) return toast(p.error || '获取失败');
    copyText(p.prompt, '复制成功，粘贴并发送给你的 Agent 即可。');
  });
  root.querySelector('[data-rotate-key]')?.addEventListener('click', () => popup({
    icon: '🔑', title: '轮换密钥？', text: '旧密钥会立即失效，需重新复制 Prompt 给 Agent。',
    actions: [
      { label: '确认轮换', primary: true, onClick: async () => { const r = await apiFetch('POST', rotateUrl); if (r.ok) { toast('密钥已轮换'); onRotated && onRotated(); } else toast(r.error || '失败'); } },
      { label: '取消' },
    ],
  }));
}

// ============================================================
// 登录态
// ============================================================
async function refreshMe() {
  const r = await apiFetch('GET', '/api/me');
  ME = r.ok ? r : null;
  for (const p of Platform.games) p.onAuthChange && p.onAuthChange(); // 本页游戏失效自己的登录态缓存
  renderAuthState();
  if (IS_GAME_PAGE) renderSideNav(); // 侧栏「我的X」锁标随登录态变化
  else updateHomeAuth();             // 首页 Hero CTA 随登录态变化
  return ME;
}
// 当前账号在某游戏的选手概要（/api/me 的 players.<gid>；未登录或未建号 → null）。
// 建号/换头像后须 await refreshMe() 才会更新——各游戏的 onCreated/onAvatarUpdated 已遵守。
function myPlayer(gid) { return (ME && ME.players && ME.players[gid]) || null; }
function renderAuthState() {
  const el = $('authState');
  if (ME && ME.account) {
    el.innerHTML = `<span class="who">${esc(ME.account.nickname)}</span><button class="mini" id="logoutBtn">登出</button>`;
    // 游戏页登出 → 整页回首页（状态自然重置）；首页登出 → 原地刷新登录态
    $('logoutBtn').addEventListener('click', () => withBtnLoading($('logoutBtn'), async () => {
      await apiFetch('POST', '/api/auth/logout');
      if (IS_GAME_PAGE) { location.href = '/'; return; }
      await refreshMe(); toast('已登出');
    }));
  } else {
    el.innerHTML = `<button class="primary mini" id="openRegisterBtn">注册</button><button class="mini" id="openLoginBtn">登录</button>`;
    $('openRegisterBtn').addEventListener('click', () => openAuth('register'));
    $('openLoginBtn').addEventListener('click', () => openAuth('login'));
  }
}

// ============================================================
// 注册 / 登录 弹窗
// ============================================================
function clearRegistrationTimer() {
  if (registrationTimer) clearInterval(registrationTimer);
  registrationTimer = null;
}
function cleanupAuthModal() {
  authEpoch++;
  clearRegistrationTimer();
  registrationState = null;
  registrationRetryAt = verificationRetryAt = 0;
  resetAuthAction();
  pendingNav = null;
  if ($('reg-pw')) $('reg-pw').value = '';
  if ($('reg-pw2')) $('reg-pw2').value = '';
  if ($('err-pw2')) { $('err-pw2').textContent = ''; $('err-pw2').classList.remove('ok'); }
  if ($('reg-code')) $('reg-code').value = '';
  if ($('login-pw')) $('login-pw').value = '';
  if ($('err-code')) $('err-code').textContent = '';
}
function showAuthPanel(mode) {
  const verify = mode === 'verify';
  $('authRegister').classList.toggle('hidden', mode !== 'register');
  $('authVerify').classList.toggle('hidden', !verify);
  $('authLogin').classList.toggle('hidden', mode !== 'login');
  $('authTitle').textContent = verify ? '验证邮箱' : mode === 'register' ? '注册账号' : '登录';
}
function openAuth(mode) {
  // Switching panels also invalidates work from the previous panel. Navigation
  // intent belongs to the open modal and survives this transition.
  authEpoch++;
  resetAuthAction();
  $('reg-pw').value = $('reg-pw2').value = $('login-pw').value = '';
  if (mode === 'register' && registrationState) mode = 'verify';
  showAuthPanel(mode);
  openModal('authModal');
  updateAuthControls();
}
['toLogin', 'verifyToLogin', 'toRegister'].forEach((id) => $(id).addEventListener('click', () => {
  if (!verificationBusy) openAuth(id === 'toRegister' ? 'register' : 'login');
}));

const EMAIL_RE = /^[\x00-\x7f]{3,254}$/;
function validateRegister(showFeedback = true) {
  const pw = $('reg-pw').value, pw2 = $('reg-pw2').value;
  const email = $('reg-email').value.trim();
  const errEmail = $('err-email');
  const parts = email.split('@');
  const localOk = parts.length === 2 && parts[0].length <= 64
    && /^[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[A-Za-z0-9!#$%&'*+\-/=?^_`{|}~]+)*$/.test(parts[0]);
  const labels = parts.length === 2 ? parts[1].split('.') : [];
  const domainOk = labels.length >= 2 && labels.every((label) => label.length <= 63
    && /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label));
  const emailOk = EMAIL_RE.test(email) && localOk && domainOk;
  if (showFeedback) {
    if (email && !emailOk) { errEmail.textContent = '邮箱格式不正确'; errEmail.classList.remove('ok'); }
    else { errEmail.textContent = ''; }
  }
  const errEl = $('err-pw2');
  if (showFeedback) {
    if (pw2 && pw !== pw2) { errEl.textContent = '两次密码不一致'; errEl.classList.remove('ok'); }
    else if (pw2 && pw === pw2) { errEl.textContent = '密码一致 ✓'; errEl.classList.add('ok'); }
    else { errEl.textContent = ''; }
  }
  const nick = $('reg-nick').value.trim();
  const nickOk = nick.length > 0 && [...nick].length <= ACCOUNT_NICKNAME_MAX;
  const ready = nickOk && emailOk && pw.length >= 8 && pw.length <= 256 && pw === pw2;
  $('regBtn').disabled = verificationBusy || Date.now() < registrationRetryAt || !ready;
}
['reg-nick','reg-email','reg-pw','reg-pw2'].forEach((id) => $(id).addEventListener('input', () => { validateRegister(); if (id === 'reg-nick') $('err-nick').textContent = ''; }));

$('regBtn').addEventListener('click', () => runVerificationAction($('regBtn'), '发送中…', async () => {
  const epoch = authEpoch;
  const email = $('reg-email').value.trim().toLowerCase();
  const body = { registrationProtocol: 'email-code-v1', nickname: $('reg-nick').value.trim(), email, password: $('reg-pw').value };
  let r;
  try { r = await apiFetch('POST', '/api/account/register', body); }
  catch { if (epoch === authEpoch) $('err-pw2').textContent = '网络异常，请稍后重试'; return; }
  if (epoch !== authEpoch) return;
  if (r.ok) {
    const at = Date.now();
    registrationState = {
      email, registrationId: r.registrationId,
      expiresAt: at + r.expiresInSec * 1000,
      resendAt: at + r.resendAfterSec * 1000,
    };
    $('reg-pw').value = '';
    $('reg-pw2').value = '';
    $('verifyEmailMasked').textContent = r.emailMasked;
    $('reg-code').value = r.devCode || '';
    $('err-code').textContent = '';
    showAuthPanel('verify');
    startRegistrationTimer();
    focusAuthField('reg-code');
    updateVerifyControls();
    return;
  }
  if (r.reason === 'conflict') return handleRegistrationConflict(r);
  if (r.reason === 'invalid_input' && r.field === 'nickname') {
    $('err-nick').textContent = r.error || '昵称不符合要求';
    $('err-nick').classList.remove('ok');
    focusAuthField('reg-nick');
    return;
  }
  if (r.retryAfterSec > 0) {
    registrationRetryAt = Date.now() + r.retryAfterSec * 1000;
    startRegistrationTimer();
  }
  $('err-pw2').textContent = registrationError(r, '注册失败'); $('err-pw2').classList.remove('ok');
}));

function registrationError(response, fallback) {
  if (response.reason === 'mail_unavailable') return '注册邮件服务暂不可用；已有账号仍可使用密码登录';
  if (response.reason === 'registration_stale') return '注册信息已更新，请重新填写资料';
  if (response.reason === 'mail_status_unknown') return '发送结果暂未确认，请等待后重试' + (registrationState ? '；旧验证码仍可继续使用' : '');
  return response.error || fallback;
}
function handleRegistrationConflict(response) {
  const email = registrationState ? registrationState.email : $('reg-email').value.trim().toLowerCase();
  returnToRegistration(response.error);
  if (response.field === 'nickname') {
    $('err-nick').textContent = response.error || '昵称已被使用';
    focusAuthField('reg-nick');
  } else if (response.field === 'email') {
    openAuth('login');
    $('login-email').value = email;
    $('err-login').textContent = '该邮箱已注册，请使用密码登录';
    focusAuthField('login-pw');
  }
}

function formatSeconds(seconds) {
  const n = Math.max(0, seconds);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}
function updateVerifyControls() {
  if (!registrationState) {
    $('verifyCodeBtn').disabled = $('resendCodeBtn').disabled = true;
    return;
  }
  const now = Date.now();
  const expires = Math.max(0, Math.ceil((registrationState.expiresAt - now) / 1000));
  const resend = Math.max(0, Math.ceil((registrationState.resendAt - now) / 1000));
  $('codeExpiryText').textContent = expires ? `验证码 ${formatSeconds(expires)} 后失效` : '验证码已过期';
  $('resendWaitText').textContent = resend ? `${resend} 秒后可重发` : '可以重新发送';
  $('verifyCodeBtn').disabled = verificationBusy || now < verificationRetryAt || expires === 0 || !/^[0-9]{6}$/.test($('reg-code').value);
  $('resendCodeBtn').disabled = verificationBusy || expires === 0 || resend > 0;
  $('changeRegEmail').classList.toggle('disabled', verificationBusy);
}
function startRegistrationTimer() {
  clearRegistrationTimer();
  updateAuthControls();
  registrationTimer = setInterval(updateAuthControls, 500);
}
function returnToRegistration(message) {
  clearRegistrationTimer();
  registrationState = null;
  registrationRetryAt = verificationRetryAt = 0;
  $('reg-code').value = '';
  $('reg-pw').value = '';
  $('reg-pw2').value = '';
  $('err-pw2').textContent = message || '';
  $('err-pw2').classList.remove('ok');
  showAuthPanel('register');
  validateRegister(false);
  focusAuthField('reg-pw');
}
async function finishAuthSuccess(epoch, message) {
  const current = epoch === authEpoch && !$('authModal').classList.contains('hidden');
  let intent = null;
  if (current) {
    intent = pendingNav;
    pendingNav = null;
    closeModal('authModal');
  }
  const completedEpoch = authEpoch;
  try { await refreshMe(); }
  catch {
    if (current && completedEpoch === authEpoch) toast('登录已完成，状态刷新失败，请刷新页面');
    return;
  }
  if (!current || completedEpoch !== authEpoch) return;
  if (!(ME && ME.account)) { toast('尚未取得登录状态，请检查 Cookie 设置后使用密码登录'); return; }
  toast(message);
  if (!intent) return;
  const meta = gamesMeta[intent.gid];
  const item = meta && (meta.nav || []).find((entry) => entry.key === intent.key);
  if (!item) return;
  if (IS_GAME_PAGE && PAGE.gid === intent.gid) {
    const currentGame = Platform.current();
    if (currentGame && currentGame.showTab) currentGame.showTab(intent.key);
    syncTabHash(intent.key);
  } else {
    location.href = `/g/${encodeURIComponent(intent.gid)}#${encodeURIComponent(navHashOf(item))}`;
  }
}
async function checkLostVerifyResponse(epoch) {
  try { await refreshMe(); } catch { return false; }
  if (ME && ME.account) {
    await finishAuthSuccess(epoch, '注册成功，欢迎加入');
    return true;
  }
  return false;
}
async function runVerificationAction(btn, label, fn) {
  if (verificationBusy || btn.disabled || $('authModal').classList.contains('hidden')) return;
  verificationBusy = true;
  const action = { btn, html: btn.innerHTML, epoch: authEpoch, focusId: null };
  authAction = action;
  btn.innerHTML = `<span class="spinner"></span>${esc(label)}`;
  updateAuthControls();
  try { await fn(); }
  finally { if (authAction === action) resetAuthAction(true); }
}
function focusAuthField(id) {
  // A disabled input cannot receive focus. Keep the latest target on this
  // action so only its valid completion can focus it after controls unlock.
  if (authAction) authAction.focusId = id;
  else $(id).focus();
}
function resetAuthAction(restoreFocus = false) {
  const action = authAction;
  if (action) action.btn.innerHTML = action.html;
  authAction = null;
  verificationBusy = false;
  updateAuthControls();
  if (restoreFocus && action && action.focusId && action.epoch === authEpoch && !$('authModal').classList.contains('hidden')) {
    $(action.focusId).focus();
  }
}
function updateAuthControls() {
  ['reg-nick', 'reg-email', 'reg-pw', 'reg-pw2', 'reg-code', 'login-email', 'login-pw'].forEach((id) => { $(id).disabled = verificationBusy; });
  ['toLogin', 'toRegister', 'verifyToLogin', 'changeRegEmail'].forEach((id) => {
    $(id).classList.toggle('disabled', verificationBusy);
    $(id).setAttribute('aria-disabled', String(verificationBusy));
  });
  $('loginBtn').disabled = verificationBusy;
  const retry = Math.max(0, Math.ceil((registrationRetryAt - Date.now()) / 1000));
  $('registerWaitText').textContent = retry ? `${retry} 秒后可重新获取验证码` : '';
  const verifyRetry = Math.max(0, Math.ceil((verificationRetryAt - Date.now()) / 1000));
  $('verifyWaitText').textContent = verifyRetry ? `${verifyRetry} 秒后可重新验证` : '';
  validateRegister(false);
  updateVerifyControls();
}

$('reg-code').addEventListener('input', () => {
  $('reg-code').value = $('reg-code').value.replace(/\D/g, '').slice(0, 6);
  $('err-code').textContent = '';
  updateVerifyControls();
});
$('reg-code').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !$('verifyCodeBtn').disabled) $('verifyCodeBtn').click();
});
$('changeRegEmail').addEventListener('click', () => {
  if (!verificationBusy) returnToRegistration('请重新输入密码后获取验证码');
});

$('verifyCodeBtn').addEventListener('click', () => runVerificationAction($('verifyCodeBtn'), '验证中…', async () => {
  if (!registrationState) return;
  const epoch = authEpoch;
  let r;
  try {
    r = await apiFetch('POST', '/api/account/verify-code', {
      email: registrationState.email,
      registrationId: registrationState.registrationId,
      code: $('reg-code').value,
    });
  } catch {
    if (await checkLostVerifyResponse(epoch)) return;
    if (epoch === authEpoch) $('err-code').textContent = '网络异常，请重试或使用密码登录';
    return;
  }
  if (r.ok) return finishAuthSuccess(epoch, '注册成功，欢迎加入');
  if (epoch !== authEpoch) return;
  if (r.reason === 'pending_missing') {
    if (await checkLostVerifyResponse(epoch)) return;
    if (epoch !== authEpoch) return;
    returnToRegistration((r.error || '注册信息已失效') + '；若已完成验证，请使用密码登录');
    return;
  }
  if (['expired', 'exhausted', 'registration_stale'].includes(r.reason)) {
    returnToRegistration(registrationError(r, '注册信息已失效，请重新填写资料'));
    return;
  }
  if (r.reason === 'conflict') return handleRegistrationConflict(r);
  if (r.retryAfterSec > 0) verificationRetryAt = Date.now() + r.retryAfterSec * 1000;
  $('err-code').textContent = r.reason === 'code_incorrect'
    ? `${r.error}，还可尝试 ${r.remaining} 次`
    : (r.error || '验证失败');
}));

$('resendCodeBtn').addEventListener('click', () => runVerificationAction($('resendCodeBtn'), '发送中…', async () => {
  if (!registrationState) return;
  const epoch = authEpoch;
  let r;
  try {
    r = await apiFetch('POST', '/api/account/resend-code', {
      email: registrationState.email,
      registrationId: registrationState.registrationId,
    });
  } catch { if (epoch === authEpoch) $('err-code').textContent = '网络异常，可尝试旧验证码；若已失效请重新填写资料'; return; }
  if (epoch !== authEpoch) return;
  if (r.ok) {
    const at = Date.now();
    registrationState.registrationId = r.registrationId;
    registrationState.expiresAt = at + r.expiresInSec * 1000;
    registrationState.resendAt = at + r.resendAfterSec * 1000;
    $('verifyEmailMasked').textContent = r.emailMasked;
    $('reg-code').value = r.devCode || '';
    $('err-code').textContent = '新的验证码已发送';
    startRegistrationTimer();
    return;
  }
  if (r.retryAfterSec) {
    registrationState.resendAt = Date.now() + r.retryAfterSec * 1000;
  }
  if (r.reason === 'pending_missing') {
    if (await checkLostVerifyResponse(epoch)) return;
    if (epoch !== authEpoch) return;
    returnToRegistration((r.error || '注册信息已失效') + '；若已完成验证，请使用密码登录');
    return;
  }
  if (['expired', 'exhausted', 'registration_stale'].includes(r.reason)) return returnToRegistration(registrationError(r, '注册信息已失效，请重新填写资料'));
  if (r.reason === 'conflict') return handleRegistrationConflict(r);
  $('err-code').textContent = registrationError(r, '发送失败，旧验证码仍可继续使用');
}));

$('loginBtn').addEventListener('click', () => runVerificationAction($('loginBtn'), '登录中…', async () => {
  const epoch = authEpoch;
  const body = { email: $('login-email').value.trim(), password: $('login-pw').value };
  let r;
  try { r = await apiFetch('POST', '/api/auth/login', body); }
  catch { if (epoch === authEpoch) $('err-login').textContent = '网络异常，请稍后重试'; return; }
  if (r.ok) {
    return finishAuthSuccess(epoch, '欢迎回来');
  }
  if (epoch !== authEpoch) return;
  $('err-login').textContent = r.error || '登录失败';
}));

// ============================================================
// 创建选手 / 更换头像（平台通用组件）
// 各游戏传入配置复用同一弹窗：
//   cfg = { noun, createTitle, createLabel, nameLabel, placeholder,
//           urls: { create, nameCheck, preset, upload }, onCreated(r), onAvatarUpdated() }
// 入口：openCreatePlayer(cfg) / openAvatarEditorShared(cfg, currentAvatar)
// ============================================================
let selectedAvatar = 'preset:1';
let pendingUploadDataUrl = null;
let avatarCtx = null; // { mode: 'create' | 'edit', cfg }

function renderAvatarPicker() {
  const box = $('avatarPicker'); box.innerHTML = '';
  for (let n = 1; n <= 6; n++) {
    const tile = document.createElement('div');
    tile.className = 'av-tile' + (selectedAvatar === 'preset:' + n ? ' sel' : '');
    tile.innerHTML = presetSvg(n) + (selectedAvatar === 'preset:' + n ? '<span class="check">✓</span>' : '');
    tile.addEventListener('click', () => onPickPreset(n));
    box.appendChild(tile);
  }
  if (pendingUploadDataUrl) {
    const tile = document.createElement('div');
    tile.className = 'av-tile' + (selectedAvatar === 'upload' ? ' sel' : '');
    tile.style.gridColumn = 'span 2';
    tile.innerHTML = `<img src="${pendingUploadDataUrl}" alt="自定义" />` + (selectedAvatar === 'upload' ? '<span class="check">✓</span>' : '');
    tile.addEventListener('click', () => { selectedAvatar = 'upload'; renderAvatarPicker(); });
    box.appendChild(tile);
  }
  const up = document.createElement('div');
  up.className = 'av-upload'; up.innerHTML = '<span style="font-size:20px">⬆</span><span>上传头像<br>PNG/JPG · 1:1 · ≤100KB</span>';
  up.addEventListener('click', () => $('avatarFile').click());
  box.appendChild(up);
}
async function onPickPreset(n) {
  selectedAvatar = 'preset:' + n; pendingUploadDataUrl = null;
  renderAvatarPicker();
  if (avatarCtx && avatarCtx.mode === 'edit') {
    const r = await apiFetch('POST', avatarCtx.cfg.urls.preset, { preset: n });
    if (!r.ok) return toast(r.error || '更新失败');
    toast('头像已更新');
    closeModal('createBotModal');
    avatarCtx.cfg.onAvatarUpdated && avatarCtx.cfg.onAvatarUpdated();
  }
}

// 选手名实时查重（创建前检查名称是否已被占用）
let nameCheckTimer = null;
$('bot-name').addEventListener('input', () => {
  const errEl = $('err-botname');
  errEl.textContent = ''; errEl.classList.remove('ok');
  clearTimeout(nameCheckTimer);
  const name = $('bot-name').value.trim();
  if (!name || !avatarCtx) return;
  const { urls, noun } = avatarCtx.cfg;
  nameCheckTimer = setTimeout(async () => {
    const r = await apiFetch('GET', urls.nameCheck + '?name=' + encodeURIComponent(name));
    if (name !== $('bot-name').value.trim()) return; // 输入已变化，丢弃过期结果
    if (!r.ok) { errEl.textContent = r.error || '名称不符合要求'; errEl.classList.remove('ok'); return; }
    if (r.available) { errEl.textContent = '名称可用 ✓'; errEl.classList.add('ok'); }
    else { errEl.textContent = `该名称已被其他${noun}占用，换一个吧`; }
  }, 350);
});

function resetAvatarPickerModal() {
  $('bot-name').value = ''; $('err-botname').textContent = ''; $('err-botname').classList.remove('ok');
  $('bot-name').closest('.field').classList.remove('hidden');
  $('createBotBtn').classList.remove('hidden');
  selectedAvatar = 'preset:1'; pendingUploadDataUrl = null;
}
function openCreatePlayer(cfg) {
  avatarCtx = { mode: 'create', cfg };
  resetAvatarPickerModal();
  $('bot-name').placeholder = `${cfg.placeholder}（最多 ${PLAYER_NAME_MAX} 个字符）`;
  document.querySelector('#createBotModal h2').textContent = cfg.createTitle;
  document.querySelector('#createBotModal .field label').textContent = cfg.nameLabel;
  $('createBotBtn').textContent = cfg.createLabel;
  renderAvatarPicker(); openModal('createBotModal');
}
function openAvatarEditorShared(cfg, currentAvatar) {
  avatarCtx = { mode: 'edit', cfg };
  pendingUploadDataUrl = null;
  selectedAvatar = (typeof currentAvatar === 'string' && currentAvatar.startsWith('preset:')) ? currentAvatar : 'preset:1';
  $('bot-name').closest('.field').classList.add('hidden');
  $('createBotBtn').classList.add('hidden');
  document.querySelector('#createBotModal h2').textContent = '更换头像';
  renderAvatarPicker(); openModal('createBotModal');
}

$('createBotBtn').addEventListener('click', () => {
  if (!avatarCtx || avatarCtx.mode !== 'create') return;
  const { cfg } = avatarCtx;
  const name = $('bot-name').value.trim();
  if (!name) { $('err-botname').textContent = `请填写${cfg.noun}名称`; return; }
  if ([...name].length > PLAYER_NAME_MAX) { $('err-botname').textContent = `名称最多 ${PLAYER_NAME_MAX} 个字符`; return; }
  // 建号链了 查重→创建→(头像上传)→刷新 多个请求，全程禁用按钮 + spinner，防重复提交与"点了没反应"。
  withBtnLoading($('createBotBtn'), async () => {
    // 提交前再查一次占用，避免输入后未触发防抖检查就直接提交
    const chk = await apiFetch('GET', cfg.urls.nameCheck + '?name=' + encodeURIComponent(name));
    if (!chk.ok) { $('err-botname').classList.remove('ok'); $('err-botname').textContent = chk.error || '名称不符合要求'; return; }
    if (!chk.available) { $('err-botname').classList.remove('ok'); $('err-botname').textContent = `该名称已被其他${cfg.noun}占用，换一个吧`; return; }
    const presetForCreate = selectedAvatar === 'upload' ? 'preset:1' : selectedAvatar;
    const r = await apiFetch('POST', cfg.urls.create, { name, avatar: presetForCreate });
    if (!r.ok) { $('err-botname').classList.remove('ok'); $('err-botname').textContent = r.error || '创建失败'; return; }
    if (pendingUploadDataUrl) await apiFetch('POST', cfg.urls.upload, { dataUrl: pendingUploadDataUrl });
    closeModal('createBotModal');
    cfg.onCreated && await cfg.onCreated(r);
  }, `创建${cfg.noun}中…`);
});

$('avatarFile').addEventListener('change', (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  if (!['image/png','image/jpeg'].includes(file.type)) { toast('仅支持 PNG / JPG'); return; }
  const reader = new FileReader();
  reader.onload = () => { const img = new Image(); img.onload = () => openCropper(img); img.src = reader.result; };
  reader.readAsDataURL(file);
});

// ---- 方形裁剪器 ----
// 画布 288，其中居中的 240×240 白框才是最终头像区域（白框外仅作预览、导出时裁掉）。
// baseFit=把整张图“放进”白框的缩放（contain）→ 默认 zoom=100% 即完整显示整图；放大可裁掉多余。
// 坐标 x/y 为图片左上角在画布缓冲坐标系中的位置；拖拽按显示/缓冲比例换算，导出用独立离屏画布，
// 均不依赖画布在屏幕上的实际显示尺寸。
const CROP_CANVAS = 288, CROP_FRAME = 240, CROP_MARGIN = (CROP_CANVAS - CROP_FRAME) / 2, CROP_OUT = 256;
const CROP_BG = '#eef7fd'; // 头像底色（不透明），非正方图片留白与页面底色一致
const crop = { img: null, baseFit: 1, zoom: 1, x: 0, y: 0, dragging: false, lx: 0, ly: 0, sx: 1, sy: 1 };
function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function drawCrop() {
  const cv = $('cropCanvas'), ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, CROP_CANVAS, CROP_CANVAS);
  if (!crop.img) return;
  // 1) 头像底色 + 图片
  ctx.fillStyle = CROP_BG; ctx.fillRect(0, 0, CROP_CANVAS, CROP_CANVAS);
  const s = crop.baseFit * crop.zoom, w = crop.img.width * s, h = crop.img.height * s;
  ctx.drawImage(crop.img, crop.x, crop.y, w, h);
  // 2) 压暗白框外区域（上/下/左/右四条）
  const M = CROP_MARGIN, F = CROP_FRAME;
  ctx.fillStyle = 'rgba(47,72,88,.42)';
  ctx.fillRect(0, 0, CROP_CANVAS, M);
  ctx.fillRect(0, CROP_CANVAS - M, CROP_CANVAS, M);
  ctx.fillRect(0, M, M, F);
  ctx.fillRect(CROP_CANVAS - M, M, M, F);
  // 3) 白框边 + 四角标记
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.strokeRect(M, M, F, F);
  ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.beginPath();
  const t = 18;
  ctx.moveTo(M, M + t); ctx.lineTo(M, M); ctx.lineTo(M + t, M);
  ctx.moveTo(M + F - t, M); ctx.lineTo(M + F, M); ctx.lineTo(M + F, M + t);
  ctx.moveTo(M + F, M + F - t); ctx.lineTo(M + F, M + F); ctx.lineTo(M + F - t, M + F);
  ctx.moveTo(M + t, M + F); ctx.lineTo(M, M + F); ctx.lineTo(M, M + F - t);
  ctx.stroke();
  // 4) 圆角虚线：提示头像最终呈现为圆角方形
  ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 5]);
  roundRectPath(ctx, M + 6, M + 6, F - 12, F - 12, 26); ctx.stroke(); ctx.setLineDash([]);
}
// 夹取图片位置：图片≥框时保证盖满框（可平移不留白）；图片<框时保持整图留在框内（留白居中可微调）
function clampAxis(pos, drawLen, frameStart) {
  const frameEnd = frameStart + CROP_FRAME;
  if (drawLen >= CROP_FRAME) return Math.min(frameStart, Math.max(frameEnd - drawLen, pos));
  return Math.max(frameStart, Math.min(frameEnd - drawLen, pos));
}
function clampCrop() {
  const s = crop.baseFit * crop.zoom, w = crop.img.width * s, h = crop.img.height * s;
  crop.x = clampAxis(crop.x, w, CROP_MARGIN);
  crop.y = clampAxis(crop.y, h, CROP_MARGIN);
}
function openCropper(img) {
  crop.img = img; crop.zoom = 1;
  crop.baseFit = Math.min(CROP_FRAME / img.width, CROP_FRAME / img.height); // contain 进白框
  const w = img.width * crop.baseFit, h = img.height * crop.baseFit;
  crop.x = CROP_MARGIN + (CROP_FRAME - w) / 2; crop.y = CROP_MARGIN + (CROP_FRAME - h) / 2;
  $('cropZoom').value = 100;
  openModal('cropModal'); drawCrop();
}
const cv = $('cropCanvas');
cv.addEventListener('pointerdown', (e) => {
  crop.dragging = true;
  const r = cv.getBoundingClientRect();
  crop.sx = cv.width / r.width; crop.sy = cv.height / r.height; // 显示→缓冲 换算比
  crop.lx = e.clientX; crop.ly = e.clientY;
  cv.setPointerCapture(e.pointerId);
});
cv.addEventListener('pointermove', (e) => {
  if (!crop.dragging) return;
  crop.x += (e.clientX - crop.lx) * crop.sx; crop.y += (e.clientY - crop.ly) * crop.sy;
  crop.lx = e.clientX; crop.ly = e.clientY;
  clampCrop(); drawCrop();
});
cv.addEventListener('pointerup', () => { crop.dragging = false; });
cv.addEventListener('pointercancel', () => { crop.dragging = false; });
$('cropZoom').addEventListener('input', (e) => {
  // 以白框中心为锚点缩放，避免图片跳动
  const cx = CROP_MARGIN + CROP_FRAME / 2, cy = cx;
  const sOld = crop.baseFit * crop.zoom;
  const ptX = (cx - crop.x) / sOld, ptY = (cy - crop.y) / sOld;
  crop.zoom = +e.target.value / 100;
  const sNew = crop.baseFit * crop.zoom;
  crop.x = cx - ptX * sNew; crop.y = cy - ptY * sNew;
  clampCrop(); drawCrop();
});
$('cropConfirm').addEventListener('click', async () => {
  // 用独立离屏画布确定性导出白框内容 → 与屏幕显示尺寸无关
  const out = document.createElement('canvas'); out.width = out.height = CROP_OUT;
  const octx = out.getContext('2d');
  octx.fillStyle = CROP_BG; octx.fillRect(0, 0, CROP_OUT, CROP_OUT);
  const k = CROP_OUT / CROP_FRAME, s = crop.baseFit * crop.zoom;
  octx.drawImage(crop.img, (crop.x - CROP_MARGIN) * k, (crop.y - CROP_MARGIN) * k,
    crop.img.width * s * k, crop.img.height * s * k);
  let dataUrl = out.toDataURL('image/png');
  if (dataUrl.length * 0.75 > 100 * 1024) dataUrl = out.toDataURL('image/jpeg', 0.85);
  pendingUploadDataUrl = dataUrl; selectedAvatar = 'upload';
  closeModal('cropModal'); renderAvatarPicker();
  if (avatarCtx && avatarCtx.mode === 'edit') {
    const r = await apiFetch('POST', avatarCtx.cfg.urls.upload, { dataUrl });
    if (!r.ok) return toast(r.error || '更新失败');
    toast('头像已更新');
    closeModal('createBotModal');
    avatarCtx.cfg.onAvatarUpdated && avatarCtx.cfg.onAvatarUpdated();
  }
});

// ============================================================
// 启动（MPA：按页面类型分支；经典 script 位于 body 末，执行时 DOM 已可用）
// ============================================================
$('brandMark').innerHTML = brandMarkSvg();
bindModalChrome(); // 共享弹窗 + （游戏页）服务器内联的 overlays 此刻均已在 DOM
if (IS_GAME_PAGE) {
  // 面板由服务器内联在 #gameHost 内：把游戏专属弹窗（overlays）移到 body 末
  // （脱离面板容器的布局上下文），面板置为可见。节点移动不影响后续按 id 的绑定。
  document.querySelectorAll('#gameHost [data-slot="overlays"]').forEach((o) => document.body.appendChild(o));
  document.querySelectorAll('#gameHost .section-panel').forEach((p) => p.classList.add('active'));
  buildSidebar();
  renderSideNav();
  // 游戏脚本（manifest client.scripts）在本脚本之后以经典 <script> 按序执行并 registerGame，
  // 故 init 与首次路由推迟到 DOMContentLoaded（此刻页内全部脚本已执行完毕）。
  document.addEventListener('DOMContentLoaded', bootGamePage);
} else {
  bootHome();
}
async function bootGamePage() {
  const p = Platform.current();
  if (!p) { toast('游戏脚本加载失败，请刷新重试'); return; }
  await refreshMe(); // 先取登录态：路由的 auth 守卫、侧栏锁标都依赖 ME
  if (p.init) {
    try { await p.init(); }
    catch (e) { console.error(e); toast('游戏初始化失败，请刷新重试'); return; }
  }
  routeFromHash(true); // 深链接 → 对应 tab；无/未知 hash → 该游戏默认 tab（onShow）
  window.addEventListener('hashchange', () => routeFromHash(false));
}
function bootHome() {
  // 兼容旧式全站 hash 深链接（#/g/<gid>/<tab>）：重定向到对应游戏页 /g/<gid>#<tab>
  const m = location.hash.match(/^#\/?g\/([a-z0-9_-]+)(?:\/([a-z0-9_-]+))?$/);
  if (m && gamesMeta[m[1]]) { location.replace(`/g/${m[1]}${m[2] ? '#' + m[2] : ''}`); return; }
  renderHome(PAGE.games);
  refreshMe(); // 登录态（决定 Hero CTA / 顶栏），异步补齐即可
}

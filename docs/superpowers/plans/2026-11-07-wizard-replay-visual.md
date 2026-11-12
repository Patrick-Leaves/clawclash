# 巫师对决回放视觉重设计 · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `/g/wizard` 的回放与试玩画面升级为「满宽 16:9 剧场 + 像素决斗厅 + 固定全场镜头 + 导播节奏」，不动规则、引擎、回放格式与服务端。

**Architecture:** 新增纯逻辑的导播层 `director.js`（预扫描事件表、智能变速时钟、时间轴标记、字幕），与绘制分离、可在 Node 里单测；`render.js` 继续用原生 Canvas 2D，升级为 640×360 逻辑分辨率、整数倍像素缩放、背景图 + 程序地砖、18 咒按形状区分、画内 HUD；离线生成器产出两张 32 色像素背景图；页面层改为剧场布局、新控件与可点击时间轴。

**Tech Stack:** 浏览器原生 Canvas 2D、原生 JS（IIFE 挂全局）、Node `node:test` + `node:vm`；零第三方依赖。

**Spec:** `docs/superpowers/specs/2026-11-07-wizard-replay-visual-design.md`（第 2 版；执行者必须同时读规格与本计划）。配套：`GameDesign/游戏设计/巫师对决/巫师对决美术与特效规格_v1.0.md`（32 色板 §1.1、18 咒形状表 §5.2、导播 §5.4、界面 §六）。

## 开工前置条件（主人决定）

工作区目前有另一项工作（「我的巫师」界面改造）未提交的改动：`games/wizard/public/app.js`、`games/wizard/public/panel.html`、`test/wizard-ui-polish.test.js`，以及其规格与计划。本计划的任务 6 也要改 `app.js` 与 `panel.html`。**开工前必须先把那项工作完成并提交，或由主人决定暂存**；不得把两项工作的改动混进同一个提交，也不得覆盖那份未提交改动。

## Global Constraints

- 零第三方依赖：不引入 PixiJS/Phaser/任何库，不改 `package.json`，不走 CDN。
- 不改：`games/wizard/engine/**`、规则与参数表、回放数据格式与 `endHash`、`server.js`、`platform/**`、`db.js`、`deploy.js`、其它三款游戏。
- 逻辑步进固定 100ms/tick；导播只改变「真实时间里推进多少 tick」与停顿，不得影响任何裁定；`createReplay` 的 `onEnd` 继续用 `WizardEngine.replayFrom(payload).endHash === payload.endHash` 判定「与记录一致」。
- 固定镜头：从首帧到末帧唯一的整体变换是 `ctx.setTransform(k,0,0,k,0,0)`（k 为整数像素倍数）；禁止推近、跟随、特写、切镜头、震屏或任何随时间变化的整体平移/缩放。
- 像素风：`ctx.imageSmoothingEnabled = false`；CSS `image-rendering: pixelated`；不使用 `filter: blur`、平滑渐变（`createLinearGradient`/`createRadialGradient` 禁用）；粒子用方块；背景图只用美术规格 §1.1 的 32 色 + 全透明。
- 逻辑分辨率 `RAW_W=640, RAW_H=360`；地砖 `TILE_W=32, TILE_H=16`；投影原点 `ORIGIN_X=224, ORIGIN_Y=100`（舞台外框 x 128–512、y 100–292，顶部 0–40 留给 HUD、底部 292–360 留给地面延伸与咒语图标）。
- 粒子上限沿用 `PARTICLE_LIMIT = 96`（低画质档 48）。
- 所有动效由传入的 `time` 计算，禁止在绘制中使用 `Date.now()` / `Math.random()`。
- 新静态资源文件名必须匹配 `server.js` 现有路由 `/games/<id>/((sprites/)?[a-z0-9_-]+.(js|html|png|svg))`；背景图放 `games/wizard/public/sprites/`。
- DOM id / class 一律 `wz` 前缀；只在巫师页注入新脚本。
- 提交需要写 `.git`，在本机沙箱下须经主人批准；**只提交，不推送、不部署**。
- 测试命令一律用 `node --test --test-concurrency=1 <文件>`（npm 包装在本机会偶发 `spawn EPERM`）。

## Review Focus

- **回放事件重复下发**（实测：一局 17 次命中，现有 `buildView` 在回放模式下会把未投递事件反复返回，渲染器累计收到 3124 条 hit）：特效、伤害数字、事件列表、字幕都必须每个事件只出现一次 → 任务 1 `freshEvents` 测试 + 任务 5「真实对局特效计数」测试。
- **预扫描失败的畸形/旧回放**：扫描抛错时播放器仍能以 1× 播放、无标记、不白屏，「与记录一致」判定不受影响 → 任务 5 测试。
- **顿帧/角力中途拖动或点标记跳转**：跳转后不残留停顿、不重复特效，继续按当前模式播放 → 任务 5 测试。
- **窗口缩放、全屏切换、高分屏（devicePixelRatio=2）与 375px 窄屏**：倍数 k 重算、不糊；窄屏画内 HUD 关闭改用下方 DOM 信息 → 任务 3 `fitCanvas` 测试 + 任务 6 CSS 断言。
- **背景图、上传立绘或精灵图加载失败**：仍画出完整大厅（程序回退）、角色、HUD → 任务 3 测试；前景图不得遮住舞台与巫师 → 任务 2 测试。

---

## 文件结构

| 文件 | 职责 | 动作 |
|---|---|---|
| `games/wizard/public/director.js` | 导播层：事件规范化/去重、整局预扫描、智能变速表、播放时钟、时间轴标记、字幕文案；纯逻辑，挂 `WizardDirector` | 新建 |
| `tools/wizard-art/hall.js` | 离线生成 `hall-back.png` / `hall-front.png`（640×360，32 色） | 新建 |
| `games/wizard/public/sprites/hall-back.png`、`hall-front.png` | 生成产物，入库 | 新建 |
| `games/wizard/public/render.js` | Canvas 绘制（大厅、地砖、角色、18 咒、HUD）+ `createReplay` / `createLive` 播放器 | 修改 |
| `games/wizard/index.js` | `client.scripts` 在 `render.js` 前加 `/games/wizard/director.js` | 修改 |
| `games/wizard/public/panel.html` | 剧场布局、新控件、时间轴标记层、可折叠事件列表 | 修改 |
| `games/wizard/public/app.js` | 绑定新控件、全屏、时间轴、画质、使用去重后的事件 | 修改 |
| `public/style.css` | 仅 `wz` 段：剧场、画布、标记形状、全屏、窄屏 | 修改 |
| `test/wizard-director.test.js` | 导播层单测 | 新建 |
| `test/wizard-hall-art.test.js` | 背景图生成器单测 | 新建 |
| `test/wizard-render.test.js` | 绘制与播放器测试（扩展现有 harness） | 修改 |
| `test/wizard-replay-ui.test.js` | 页面/样式/manifest 静态契约 | 新建（不改 `wizard-ui-polish.test.js`，避免与另一项工作冲突） |

依赖顺序：任务 1、任务 2 互相独立，可并行 → 任务 3 → 任务 4 → 任务 5（需要任务 1）→ 任务 6 → 任务 7。

---

### Task 1: 导播层 `director.js`

**Files:**
- Create: `games/wizard/public/director.js`
- Test: `test/wizard-director.test.js`

**Interfaces:**
- Consumes: 引擎 `WizardEngine.initMatchState / step / buildView`（Node 中 `require('../games/wizard/engine/engine.js')`；浏览器中全局 `WizardEngine`）。`buildView(st,'a')` 的 `me` 恒为左方；事件形如 `{ time, type, who:'me'|'opponent', spell?, damage?, reason? }`，事件发生的 tick = `Math.round(time*10)`；`step` 后 `st.tick` 已 +1。
- Produces（挂 `root.WizardDirector`，同时 `module.exports` 供 Node 使用）:
  - 常量 `SLOW = 0.4`、`TICK_MS = 100`、`SPEEDS = ['smart', 0.25, 0.5, 1, 2]`、`DEFAULT_SPEED = 'smart'`。
  - `normalize(viewEvent) -> { tick:int, type:string, side:'left'|'right', spell?:string, damage?:number, reason?:string }`。
  - `freshEvents(view, tickJustRun:int) -> NormEvent[]`：只保留 `tick === tickJustRun` 的事件并规范化。
  - `scanReplay(payload, Engine) -> { events: NormEvent[], endTick:int, over:{winner,reason}, level:(spell)=>1|2|3 }`：按 `createReplay` 现有 `build()` 的方式（`seatDrawn===false ? rngLog.slice() : rngLog.slice(1)`、`mapDecisions`）独立重建一份状态跑到终局；`over.reason==='ko'` 时追加 `{ tick:endTick-1, type:'ko', side: winner==='a'?'left':'right' }`；不得修改 `payload`。把 `mapDecisions` 从 `render.js` 移到这里并导出，`render.js` 改为调用它。
  - `buildSchedule(events, endTick, level) -> { rate: Float32Array(endTick), hold: Uint16Array(endTick) }`，默认 rate 1，窗口重叠取最小 rate、hold 取最大：
    | 事件 | 放慢窗口（含两端，越界截断） | hold（ms，加在该 tick） |
    |---|---|---|
    | `chant` | t … t+2 | 100 |
    | `hit`（damage>0 或该咒有状态） | t−2 … t+4 | 1、2 级 150，3 级 250 |
    | `interrupt` | t … t+3 | 200 |
    | `clash` → 下一个 `clashEnd` | clash.t … clashEnd.t+4 | clashEnd 处 250 |
    | `ko` | t−9 … t | 300 |
    | `burn` / `bleed` / `blocked` / `charge` / `release` | 不放慢 | 0 |
  - `marks(events, endTick) -> { tick, kind:'chant'|'hit'|'clash'|'ko', side }[]`：chant→chant；hit/interrupt→hit；clash→clash（clashEnd 不重复标）；ko→ko。
  - `createClock(schedule|null) -> { advance(dtMs, speed) -> { steps:int, alpha:number }, reset(), holding():boolean }`：
    - 数字 speed：`acc += dt*speed`，忽略 rate 与 hold。
    - `'smart'`：先消耗剩余 hold（多出的 dt 继续用）；再 `acc += dt*rate[curTick]`，每满 100 走一步；走完的 tick 若 `hold>0` 则进入停顿并结束本次循环。`schedule` 为 null 时 `'smart'` 等同 1×。
    - 时钟自己维护 `curTick`；`reset(tick=0)` 清空 acc/hold 并设 `curTick`。
  - `captionFor(ev, names:{left,right}, spellName:(id)=>string) -> { slot:'left'|'right'|'center', text } | null`：chant →（对应侧）`${name} · ${咒名}`；interrupt → `${name}的${咒名}被打断`；clash → center `光束对撞 · 角力开始`；clashEnd → center，tie 为 `光束对撞：两败俱伤`，否则 `${name} 角力取胜`；ko → center `${name} 击倒对手`；其它 null。`names` 缺省为 `{ left:'左方', right:'右方' }`。

- [ ] **Step 1: 写失败测试** `test/wizard-director.test.js`（用 `vm` 加载 `director.js`，`Engine = require('../games/wizard/engine/engine.js')`，对局用 `require('../games/wizard/engine/training_bots.js')` 的 `makeDuelist` 与 `TRAINING[0].spells`，`E.playMatch(..., { spells, timing:false, log:true })` 得到 payload）：
  - `freshEvents 每个事件只返回一次`：逐 tick 回放真实对局，`freshEvents` 的累计条数 === `st.seq`，且 hit 条数 === `rec.hits.a + rec.hits.b`。
  - `scanReplay 不改 payload 且 endTick 等于引擎终局`：`JSON.stringify(payload)` 前后相同；`endTick === E.replayFrom(payload).ticks`；20 个种子单局扫描 < 200ms。
  - `ko 追加合成事件`：构造 `over.reason==='ko'` 的局（循环种子直到出现），最后一条为 `type:'ko'`，`tick === endTick-1`。
  - `buildSchedule 窗口与停顿`：`buildSchedule([{tick:10,type:'hit',side:'left',spell:'fireball',damage:10}], 30, ()=>1)` → `rate[7]===1`，`rate[8]` 到 `rate[14]` 全为 `0.4`，`rate[15]===1`，`hold[10]===150`；`spell:'shatter'` 且 level 3 时 `hold[10]===250`；`burn` 事件不改变 rate。
  - `角力整段放慢`：clash 在 t=20、clashEnd 在 t=35 → `rate[20..39]` 全为 0.4，`hold[35]===250`。
  - `时钟数字档`：`createClock(null).advance(250, 1)` → `{steps:2, alpha:0.5}`；`advance(100, 0.25)` 累计 4 次才走 1 步。
  - `时钟智能档停顿`：hold[0]=150、rate 全 1：`advance(100,'smart')` → steps 1 且 `holding()===true`；`advance(100,'smart')` → steps 0；再 `advance(100,'smart')` → steps 0、`alpha===0.5`；`reset()` 后 `holding()===false`。
  - `时钟智能档放慢`：rate 全 0.4 → `advance(250,'smart').steps === 1`。
  - `字幕文案`：chant 炎弹咒左方 → `{slot:'left', text:'左方 · 炎弹咒'}`；clashEnd tie → `'光束对撞：两败俱伤'`；burn → `null`。
- [ ] **Step 2: 运行确认失败**：`node --test --test-concurrency=1 test/wizard-director.test.js` → FAIL（找不到 director.js）。
- [ ] **Step 3: 实现 `director.js`**（IIFE 写法同 `render.js`：`(function(root){ ... root.WizardDirector = api; if (typeof module!=='undefined') module.exports = api; })(typeof self!=='undefined'?self:this)`）。`level` 取自 `st.book[spell].level`。
- [ ] **Step 4: 运行确认通过**：同上命令 → 全部 PASS。
- [ ] **Step 5: 提交**：`git add games/wizard/public/director.js test/wizard-director.test.js` → `git commit -m "feat(wizard): 回放导播层（事件去重、预扫描、智能变速时钟、时间轴标记、字幕）"`

---

### Task 2: 像素决斗厅背景图生成器

**Files:**
- Create: `tools/wizard-art/hall.js`、`games/wizard/public/sprites/hall-back.png`、`games/wizard/public/sprites/hall-front.png`
- Test: `test/wizard-hall-art.test.js`

**Interfaces:**
- Consumes: `games/wizard/pixel_validate.js` 的 `encodePng(width, height, rgba)`、`parsePng(buf) -> { width, height, rgba }`。
- Produces: `module.exports = { PALETTE, LAYOUT, renderBack() -> Uint8Array(640*360*4), renderFront() -> Uint8Array, generate(outDir?) -> string[] }`；`LAYOUT = { RAW_W:640, RAW_H:360, TILE_W:32, TILE_H:16, ORIGIN_X:224, ORIGIN_Y:100 }`（任务 3 会断言与 `WizardRender.LAYOUT` 相同）；`PALETTE` 为美术规格 §1.1 的 32 个色值。命令行运行 `node tools/wizard-art/hall.js` 写出两张 PNG。

画面内容（按美术规格 §2.2，左上光源）：
- **back**（不透明）：远景夜空（按行用 `#0b0e1a`→`#151a2e`→`#232a45` 色带 + 抖动点过渡，无渐变）、星点、两排拱形高窗、柱廊、中景看台阶梯；舞台菱形四周的石质地面**延伸到画面边缘**并以色阶/抖动逐步变暗；舞台菱形下方两条前缘画 **8px 石台侧面**（`#4a4f63`/`#62677d`，1px `#0b0e1a` 描边）。舞台菱形本身只画底色（地砖由程序画）。旗帜、火苗**不画**在图里（程序动画负责），但留出旗杆与火盆底座。
- **front**（大部分透明）：画面底部的前景栏杆柱与两只火盆底座、左右下角的半截柱子。**舞台菱形外扩 4px 的区域、以及菱形上方 56px 的带状区域必须全透明**（巫师高 48px，不得被遮）。

- [ ] **Step 1: 写失败测试** `test/wizard-hall-art.test.js`：
  - `两张图尺寸正确且只用 32 色`：`parsePng` 读两张入库 PNG，宽高 640×360；每个像素 alpha 为 0 或 255，alpha=255 的 RGB 必在 `PALETTE`；`PALETTE.length === 32`。
  - `背景不透明、前景不遮舞台`：back 全部 alpha=255；front 在点 `proj(x+.5, y+.5)`（18×6 全部格心，及每个格心上移 1–56px 的像素）alpha 全为 0，`proj` 用 `LAYOUT` 计算。
  - `生成确定且体积小`：`generate(临时目录)` 两次输出字节完全相同，且与入库文件一致；每张 < 80KB。
  - `地面延伸到边缘`：back 第 300–359 行中非夜空色（不属于 `#0b0e1a #151a2e #232a45`）的像素占比 > 30%（证明台外有地面而非纯黑）。
- [ ] **Step 2: 运行确认失败**：`node --test --test-concurrency=1 test/wizard-hall-art.test.js` → FAIL。
- [ ] **Step 3: 实现 `hall.js`**，写法参照 `tools/wizard-art/gen.js`（`canvas(w,h)` 像素缓冲 + 字符/几何绘制），只写整数像素。
- [ ] **Step 4: 生成并运行测试**：`node tools/wizard-art/hall.js` 后再跑 Step 2 命令 → PASS。
- [ ] **Step 5: 提交**：`git add tools/wizard-art/hall.js games/wizard/public/sprites/hall-back.png games/wizard/public/sprites/hall-front.png test/wizard-hall-art.test.js` → `git commit -m "feat(wizard): 生成 32 色像素决斗厅背景与前景图"`

---

### Task 3: 画布尺寸、像素缩放与大厅绘制

**Files:**
- Modify: `games/wizard/public/render.js`（常量区 :6-8、`drawStage` :85-138、`drawScene` :362-384、两个播放器里 `canvas.width = RAW_W` 处）
- Test: `test/wizard-render.test.js`

**Interfaces:**
- Consumes: 任务 2 的图片路径 `/games/wizard/sprites/hall-back.png`、`hall-front.png` 与 `LAYOUT` 数值。
- Produces（追加到 `root.WizardRender` 导出）:
  - `LAYOUT`（同任务 2 的对象）、`proj(x, y) -> [sx, sy]`。
  - `fitCanvas(canvas, { dpr? }) -> { k:int, cssWidth:number, hudInCanvas:boolean }`：`cssWidth = canvas.clientWidth || RAW_W`；`k = max(1, min(4, round(cssWidth * dpr / RAW_W)))`，`dpr` 缺省 `root.devicePixelRatio || 1`；设置 `canvas.width = RAW_W*k`、`canvas.height = RAW_H*k`；`hudInCanvas = cssWidth >= 720`；若有 `canvas.parentElement` 则 `classList.toggle('wz-hud-in-canvas', hudInCanvas)`。
  - `drawScene(ctx, opts)` 新增 opts：`k`（缺省 1）、`quality:'high'|'low'`（缺省 'high'）。首行 `ctx.setTransform(k,0,0,k,0,0)`，之后不得再有整体变换。绘制顺序：`drawHall`（背景图或回退）→ 程序地砖与中线 → 区域 → 角色 → 飞弹 → 特效 → `drawHallFront`（前景图）→ 角力 → HUD（任务 4）。
  - `drawHall(ctx, time, quality)`：背景图就绪则 `drawImage(back,0,0)`；否则程序回退（夜空色带、地面延伸、石台侧面，均用 32 色 `fillRect`）。之后画环境动效：左蓝右红两面旗（按 `time` 逐列像素位移飘动）、两只火盆火苗（4 帧方块，帧号 `floor(time/120)%4`）、中线符文呼吸（沿用现有 `x===9` 脉动）、浮尘（`quality==='high'` 时 12 颗方块，位置由 `time` 与序号确定）。
  - 现有 `star()` 的 `Date.now()` 改为传入 `time`。

- [ ] **Step 1: 扩展测试**（在现有 harness 中：`Image` 对 `hall-` 路径给 width 640/height 360；ctx Proxy 记录 `setTransform`、`fillRect` 调用；harness 新增 `context.devicePixelRatio`）：
  - `LAYOUT 与生成器一致`：`WizardRender.LAYOUT` 深等于 `require('../tools/wizard-art/hall.js').LAYOUT`；`proj(0,0)` 为 `[224,100]`，`proj(18,6)` 为 `[416,292]`。
  - `fitCanvas 整数倍与 HUD 切换`：clientWidth 960、dpr 1 → k=2（`round(1.5)`）、`canvas.width===1280`、hudInCanvas true；clientWidth 375、dpr 2 → k=1、hudInCanvas false 且 parent classList 收到 `('wz-hud-in-canvas', false)`；clientWidth 1920、dpr 2 → k=4（上限）。
  - `每帧只有一次固定 setTransform`：以 k=2 连续 `drawScene` 50 次（time 递增），所有 `setTransform` 调用参数均为 `[2,0,0,2,0,0]`。
  - `背景图失败仍画完整大厅`：`broken:true` 时 `drawScene` 不抛错，且 `fillRect` 覆盖到画面第 300 行以下（地面回退存在）。
  - `绘制不读系统时间与随机数`：在 vm context 里把 `Date.now`、`Math.random` 替换为抛错函数，`drawScene`（含 `status.stun>0`）不抛错。
  - 现有 4 个测试保持通过（精灵选帧、上传/守护兽、石化滤镜、96 上限）。
- [ ] **Step 2: 运行确认失败**：`node --test --test-concurrency=1 test/wizard-render.test.js` → 新增用例 FAIL。
- [ ] **Step 3: 实现**：改常量与 `proj`，新增 `fitCanvas`、`drawHall`、`drawHallFront`，`drawScene` 接 `k/quality`；两个播放器建立时改为调用 `fitCanvas`，并在 `root.ResizeObserver` 存在时观察 `canvas`、变化时重算 k（否则监听 `resize`），`destroy()` 时解除。
- [ ] **Step 4: 运行确认通过**：同 Step 2 命令 → 全部 PASS。
- [ ] **Step 5: 提交**：`git add games/wizard/public/render.js test/wizard-render.test.js` → `git commit -m "feat(wizard): 640x360 像素剧场画布、整数倍缩放与像素决斗厅绘制"`

---

### Task 4: 18 咒按形状区分、打击感与画内 HUD

**Files:**
- Modify: `games/wizard/public/render.js`（`drawEffects`、`drawProjectiles`、`drawZones`、`drawClash`，新增 HUD 绘制）
- Test: `test/wizard-render.test.js`

**Interfaces:**
- Consumes: 任务 3 的 `drawScene(ctx, opts)`、`proj`；视图字段 `me/opponent.{hp, focus, spells[{id,level,cooldown}], casting{spell,aim,releaseIn}}`、`game.{time,timeLimit,clash,spellbook}`。
- Produces:
  - `SPELL_SHAPE`：18 个咒语 → 互不相同的形状键，取自美术规格 §5.2：`stun:'zigzag'`、`disarm:'pillar'`、`tickle:'bubbles'`、`fireball:'comet'`、`frost:'icicle'`、`cleave:'crescent'`、`shield:'dome'`、`petrify:'rubble'`、`impede:'rings'`、`silence:'thread'`、`dispel:'halo'`、`dance:'notes'`、`shatter:'shards'`、`blast:'mortar'`、`shadowblade:'slashes'`、`guardian:'beast'`、`hang:'hook'`、`hellfire:'flames'`。每个形状键对应一个绘制函数（方块/折线/像素圈，不用柔边圆点）。
  - `STATUS_TEXT = { stun:'昏迷', disarm:'缴械', silence:'封咒', petrify:'石化', dance:'乱舞', hang:'倒悬', slow:'减速' }`。
  - 特效寿命（真实毫秒）：`TEXT_LIFE = 1200`（伤害数字与状态名）、光束/锥形 450、命中爆发 450、`EDGE_LIFE = 300`（画面边缘光）。
  - `drawScene` 新增 opts：`hud: { names:{left,right}, captions: { slot, text, until }[] } | null`（null 时不画 HUD）、`edge: { color, time, life } | null`（命中边缘光，画面四周 2px 色框随时间淡出，不移动画面）。
  - 画内 HUD 布局（逻辑像素）：顶部两侧名字 + 血条（各宽 180，高 6）+ 10 个专注菱形；顶部中间倒计时（角力时由 `drawClash` 的角力条替代，角力条下方 center 字幕「角力 第 n / 5 回合」）；底部两角各 6 个 16×16 咒语图标（按 `SPELL_SHAPE` 画小图标，冷却时暗色遮罩 + 剩余秒数，吟唱中的图标外框闪烁）；字幕：`left`/`right` 槽在各自血条下方，`center` 槽在画面上方 1/3 处，`time < until` 时显示。
  - 新增 `makeHitEffects(ev, view, spellbook) -> fx[]`（供任务 5 两个播放器共用）：按事件生成命中爆发（方块粒子 8–12 颗）、伤害数字 `-n`、该咒状态名（取 `spellbook[ev.spell].status` 的键与 `slow`，映射 `STATUS_TEXT`）；以及 `makeReleaseEffects(ev, view, spellbook) -> fx[]`（按 `SPELL_SHAPE` 生成光束/锥/自身光环）。

- [ ] **Step 1: 写失败测试**：
  - `18 咒形状各不相同且都能画`：`Object.keys(SPELL_SHAPE).length===18`，值去重后仍为 18；对每个咒语分别构造飞弹（proj 类）、`makeReleaseEffects`（beam/cone/self/summon 类）或区域（area 类）后 `drawScene` 不抛错。
  - `形状不只靠颜色`：对每个咒语单独绘制一次，记录 ctx 调用序列的「操作签名」（方法名序列，忽略颜色与坐标）；18 个签名两两不同。
  - `伤害数字停留 1.2 秒并带状态名`：`makeHitEffects({type:'hit',spell:'stun',damage:8,side:'right'}, view, book)` 含 `text:'-8'` 且 `life===1200`，含 `text:'昏迷'`。
  - `HUD 只在提供 hud 时绘制`：`hud:null` 时不出现 `fillText` 调用含名字；提供 `hud.names.left='甲'` 时出现。
  - `边缘光不移动画面`：带 `edge` 绘制时 `setTransform` 仍只调用一次且参数不变。
- [ ] **Step 2: 运行确认失败**：`node --test --test-concurrency=1 test/wizard-render.test.js`。
- [ ] **Step 3: 实现**：按上表重写 `drawProjectiles`/`drawEffects`/`drawZones` 的分派（由 `SPELL_SHAPE` 选函数），新增 HUD 与边缘光；删除现有任何柔边圆（`arc` 填充飞弹改为像素方块组合）。
- [ ] **Step 4: 运行确认通过**：同上 → PASS。
- [ ] **Step 5: 提交**：`git add games/wizard/public/render.js test/wizard-render.test.js` → `git commit -m "feat(wizard): 18 咒按形状区分、命中边缘光与画内像素 HUD"`

---

### Task 5: 播放器接入导播层

**Files:**
- Modify: `games/wizard/public/render.js`（`createReplay` :400-511、`createLive` :516-585、导出 :587）
- Test: `test/wizard-render.test.js`

**Interfaces:**
- Consumes: 任务 1 全部导出（运行时读 `root.WizardDirector`）；任务 3 `fitCanvas`；任务 4 `makeHitEffects`/`makeReleaseEffects`/`hud`/`edge`。
- Produces（`app.js` 依赖的对外形态）:
  - `createReplay(canvas, payload, hooks)`：
    - 建立时调用 `WizardDirector.scanReplay(payload, WizardEngine)`，`try/catch`：失败则 `scan=null`，时钟用 `createClock(null)`、无标记、仍可播放。
    - 每次 `stepOnce` 用 `freshEvents(view, st.tick-1)` 取事件，**只**对这些事件生成特效与字幕（字幕 `until = now + 1200`）；hit 事件设置 `edge`。
    - 默认 speed 为 `WizardDirector.DEFAULT_SPEED`（'smart'）。
    - 方法：`play()`、`pause()`、`toggle()`、`playing() -> boolean`、`setSpeed('smart'|0.25|0.5|1|2)`、`stepFrame()`（暂停状态下前进 1 tick，alpha=1）、`seek(tick)`（重建状态、步进到 tick、`clock.reset(tick)`、清空 fx/captions/edge、暂停）、`marks() -> mark[]`、`endTick() -> int`（扫描失败时为 `payload.maxTicks||900`）、`setQuality('high'|'low')`、`setNames({left,right})`、`destroy()`、`state()`、`_finish`、`_debug() -> { fx:number, captions:number }`。
    - `hooks.onTick` 参数：`{ tick, maxTicks, endTick, over, hp, focus, clash, spells, events }`，其中 `events` 为**去重后的规范化事件**（`side` 字段，非 `who`）。
    - `hooks.onEnd({ over, integrityOk })` 语义不变。
  - `createLive(canvas, opts, hooks)`：不预扫描、不变速；事件同样走 `freshEvents`；chant 出字幕、命中 1200ms 数字与边缘光；`opts.names`（缺省 `{left:'我', right:'对手'}`）；新增 `setQuality`；其余方法不变（`play/pause/setDir/cast/destroy/state/info`），`hooks.onTick` 保留 `view` 字段。
  - 画质：`quality==='low'` 时特效上限 48、关闭浮尘；初值 `root.matchMedia && matchMedia('(max-width: 620px)').matches ? 'low' : 'high'`。

- [ ] **Step 1: 写失败测试**（harness 增加：`WizardEngine = require('../games/wizard/engine/engine.js')`、vm 先加载 `director.js` 再加载 `render.js`、手动 `requestAnimationFrame` 队列 `tickFrames(n, dtMs)`、fake canvas `{ getContext, clientWidth:960, style:{}, parentElement:{ classList:{ toggle(){} } } }`；payload 由 `playMatch(..., {log:true})` 生成并附 `appearances`）：
  - `回放特效只按真实事件生成`：1× 档跑完整局，统计生成过的 `text` 特效中以 `-` 开头的条数 === 实际造成伤害的 hit/burn/bleed 事件数（由 `scanReplay` 事件表算出）。
  - `onTick 事件去重`：所有 `onTick` 收到的 `events` 拼起来条数 === `scanReplay(...).events` 中非 ko 条数。
  - `默认智能档且比 1× 慢、比 0.5× 快`：同一局分别以 'smart'、1、0.5 跑到终局（每帧 16ms），所需帧数满足 `frames(1) < frames('smart') < frames(0.5)`（若该局事件稀少导致不满足，换一个事件较多的种子并在测试注释里写明种子）。
  - `跳转清空停顿与特效`：智能档播放到第一个 hit 之后立即 `seek(marks()[0].tick)`，`_debug().fx===0`、`_debug().captions===0`、不在停顿中（随后 `play()` 一帧内 tick 前进或进入该 tick 自己的停顿）。
  - `扫描失败仍能播放`：把 `WizardDirector.scanReplay` 替换为抛错，`createReplay` 不抛错、`marks()` 为空、`play()` 后能走到终局并触发 `onEnd`。
  - `长局粒子不累积`：60 秒（3750 帧 × 16ms）智能档播放中每帧 `_debug().fx <= 96`；`setQuality('low')` 后 `<= 48`。
  - `endHash 校验不受节奏影响`：以 'smart' 与 2 各跑完，`onEnd` 的 `integrityOk` 均为 true；篡改 `payload.endHash` 后为 false。
  - `固定镜头`：整局所有 `setTransform` 调用参数相同。
- [ ] **Step 2: 运行确认失败**：`node --test --test-concurrency=1 test/wizard-render.test.js`。
- [ ] **Step 3: 实现**：播放器主循环改为 `const { steps, alpha } = clock.advance(dt, speed)`，循环 `steps` 次 `stepOnce()`；停顿期间不步进、不插值推进，但特效与环境动效照常按真实 dt 推进；删除旧的 `pushEffects` 中依赖重复事件的逻辑，改用任务 4 的生成函数。
- [ ] **Step 4: 运行确认通过**：同上；并跑 `node --test --test-concurrency=1 test/wizard-appearance-ui.test.js`（mock 了 `createLive`，必须仍通过）。
- [ ] **Step 5: 提交**：`git add games/wizard/public/render.js test/wizard-render.test.js` → `git commit -m "feat(wizard): 回放与试玩接入导播层（智能变速、顿帧、字幕、去重事件、画质档）"`

---

### Task 6: 页面剧场布局、控件与时间轴

**Files:**
- Modify: `games/wizard/index.js:41`、`games/wizard/public/panel.html:7-54`、`games/wizard/public/app.js`（`startPlaying` :159-201、`showReplay` :228-267、`bindReplayControls` :269-285）、`public/style.css`（`wz` 段 :668-695 与窄屏媒体块）
- Test: `test/wizard-replay-ui.test.js`（新建）

**Interfaces:**
- Consumes: 任务 5 播放器对外方法与 `onTick` 字段。
- Produces（DOM 契约）:
  - `client.scripts` 为 `['/wizard-engine.js', '/games/wizard/director.js', '/games/wizard/render.js', '/games/wizard/pixelate.js', '/games/wizard/app.js']`。
  - 试玩与回放两个 `.panel-page` 加 class `wz-theater`；两块 `<canvas>` 的 `width="640" height="360"`；每个 `.wz-stage-wrap` 内保留现有 `.wz-hud`（窄屏用），新增全屏按钮 `wzPlayFull` / `wzRpFull`。
  - 回放控件：`wzRpPlay`、`wzRpStep`（逐帧）、速度按钮 `data-wz-speed` 取值 `smart|0.25|0.5|1|2`（文案「智能」「0.25×」「0.5×」「1×」「2×」，默认 `smart` 高亮）、`wzRpProgress`（`max` 设为 `endTick()`）、时间轴标记层 `<div id="wzRpMarks" class="wz-marks">`（叠在进度条上，每个标记是 `<button class="wz-mark wz-mark-<kind>" data-wz-tick="n" title="12.3s 命中">`，点击调用 `seek(n)` 后 `play()`）、`wzRpTime`、画质开关 `<label><input type="checkbox" id="wzRpLow"> 简化特效</label>`（试玩同样有 `wzPlayLow`）。
  - 事件列表改为 `<details class="wz-eventlog-wrap" open><summary>事件记录</summary><div id="wzRpLog" class="wz-eventlog"></div></details>`；`app.js` 用 `onTick.events`（已去重、`side` 字段）生成文案，原文案格式不变。
  - 全屏：`toggleFullscreen(wrap)`——支持 `requestFullscreen` 用之，否则给 `wrap` 切换 class `wz-pseudo-full`（固定铺满视口）；退出同理；切换后播放器经 ResizeObserver 自动重算倍数。
  - CSS：`.panel-page.wz-theater { max-width: 1280px; }`；`.wz-canvas { width:100%; aspect-ratio:16/9; max-width:none; image-rendering:pixelated; }`；`.wz-hud-in-canvas .wz-hud { display:none; }`；`.wz-hud` 去掉 `max-width:480px`；`.wz-stage-wrap:fullscreen` 与 `.wz-pseudo-full` 下画布 `width:min(100vw, calc(100vh * 16 / 9))` 居中、黑底；标记形状用 CSS 区分（chant 方块、hit 菱形、clash 三角、ko 圆点），不只靠颜色；`@media (max-width: 620px)` 中控件换行、标记层与进度条不撑出容器、无横向滚动（`min-width:0`、`overflow-wrap`）。

- [ ] **Step 1: 写失败测试** `test/wizard-replay-ui.test.js`（读文件做静态断言，参照 `wizard-ui-polish.test.js` 的 `read`/`extractCssBlock` 写法，**不修改**那个文件）：
  - `manifest 先载入导播再载入渲染`：`require('../games/wizard').client.scripts` 深等于上面的数组；其余三款游戏 manifest 的 scripts 不含 `director.js`。
  - `面板提供剧场与新控件`：panel 含 `wz-theater`（2 处）、`width="640" height="360"`（2 处）、`wzRpStep`、`wzRpFull`、`wzPlayFull`、`wzRpMarks`、`wzRpLow`、`data-wz-speed="smart"`、`data-wz-speed="0.25"`、`<details class="wz-eventlog-wrap"`；不再含 `width="480"`。
  - `样式去掉 480 限制并像素化`：style.css 的 `.wz-canvas` 块不含 `max-width: 480px`、含 `aspect-ratio: 16 / 9` 与 `image-rendering: pixelated`；含 `.wz-hud-in-canvas .wz-hud`、`.wz-pseudo-full`、四种 `.wz-mark-` 类；`wz` 段内不出现 `blur(`。
  - `app 使用去重事件与新接口`：`showReplay` 体内出现 `marks()`、`endTick()`、`e.side`，不再出现 `e.who`；`bindReplayControls` 处理 `'smart'`（不对 speed 一律 `+` 转数字）、`stepFrame`、`toggleFullscreen`。
- [ ] **Step 2: 运行确认失败**：`node --test --test-concurrency=1 test/wizard-replay-ui.test.js`。
- [ ] **Step 3: 实现** panel / app / css / manifest 改动；`setSpeed` 传值规则：`v === 'smart' ? 'smart' : Number(v)`。回放打开时把 `names` 传给 `setNames`，试玩传 `names:{left:myName,right:def.name}`。
- [ ] **Step 4: 运行确认通过**：Step 2 命令 PASS；并跑 `node --test --test-concurrency=1 test/wizard*.test.js test/browser-bundles.test.js test/registry-contract.test.js` → 全部 PASS。
- [ ] **Step 5: 提交**：`git add games/wizard/index.js games/wizard/public/panel.html games/wizard/public/app.js public/style.css test/wizard-replay-ui.test.js` → `git commit -m "feat(wizard): 回放剧场布局、全屏、智能变速控件与可点击时间轴"`

---

### Task 7: 全量验证、本地浏览器自查与文档收尾

**Files:**
- Modify: `docs/superpowers/specs/2026-11-07-wizard-replay-visual-design.md`（状态行）、`GameDesign/游戏设计/巫师对决/巫师对决_阶段交接_2026-11-03.md`（续记）、`QA/巫师对决回归测试清单_v1.0.md`（顶部状态，仅记自动证据，不勾手动项）、`QA/README.md` 顶部状态行

- [ ] **Step 1: 全量测试**：`node --test --test-concurrency=1` → 退出码 0、无失败；`npm run test:rules` → 12/12；`node --test --test-concurrency=1 test/wizard*.test.js` → 全部通过（记下条数）。
- [ ] **Step 2: 禁用项扫描**：在 `games/wizard/public/render.js`、`director.js` 中 grep `createLinearGradient|createRadialGradient|blur\(|Date\.now|Math\.random|shake`，绘制路径内必须 0 处（`createLive` 里生成对局种子的 `Math.random` 属于对局逻辑，允许保留并在报告中说明）。
- [ ] **Step 3: 本地浏览器自查**（`node server.js`，开发配置见 `.claude/launch.json`；用本地库，不碰生产）：打开 `/g/wizard#play` 开一局试玩、在「看我的脚本打一场」或天梯回放打开一局，逐项截图：①1366×768 与 1920×1080 下画面满宽、全屏可用；②首末帧机位一致；③舞台有厚度、台外地面、旗帜与火苗在动；④默认「智能」下吟唱有字幕、命中有停顿与 1.2 秒数字；⑤时间轴标记点击可跳；⑥结尾「✅ 与记录一致」；⑦375px 窄屏无横向滚动、HUD 在下方；⑧勾「简化特效」后浮尘消失。截图存 `QA/巫师对决回放重设计本地自查_2026-11-xx/`。
- [ ] **Step 4: 文档收尾**：规格状态改为「已在本地实现，未推送、未部署」；交接文件加续记（做了什么、测试条数、自查截图位置、剩余待主人目视的 QA 项 `WZ-FE-02/04/05/06/08`）；QA 清单与 `QA/README.md` 顶部状态行同步。**不勾选任何手动 QA 项**（须主人目视）。
- [ ] **Step 5: 提交**：`git add` 上述文档与截图目录 → `git commit -m "docs(wizard): 回放视觉重设计本地实现记录与 QA 状态"`。不推送。

---

## 给主人的验收清单（任务 7 之后，主人在浏览器里看）

1. 回放画面占满内容区，点「全屏」能铺满屏幕；整局镜头不动，两个巫师和中线一直都在画面里。
2. 舞台不再悬在黑里：能看到高台侧面、台外的地面、高窗和看台；旗子和火苗在动；放大看像素边缘清楚、不糊。
3. 默认「智能」速度下：有人开始念咒，画面上立刻出现「谁 · 什么咒」；打中时画面停一下，伤害数字停留约 1 秒多；平时走位不拖沓。
4. 进度条上有不同形状的小标记，点一下就跳到那个时刻。
5. 播完显示「✅ 与记录一致」。
6. 手机竖屏打开不需要左右滑动；首页和另外三款游戏看起来和以前一样。

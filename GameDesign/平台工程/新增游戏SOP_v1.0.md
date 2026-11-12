# 新增一款游戏 · 标准作业流程（SOP）v1.0

> **2026-10-24 当前状态**：接入示例以钳王争霸、象棋暗战为准；囚徒不再提供参考实现，其历史标识和头像前缀不得复用。**同日第三款游戏「黑白棋」（`games/reversi/`）已按本 SOP 接入、通过本地全量测试，并已于 2026-10-24 21:07 部署生产（`6265de8`），可作为最新的完整参考实现。** 生产在线囚徒数据与头像已清理并重启复核，普通启动不会重新导入；历史备份仍按范围保留。详见[移除说明](囚徒困境移除说明_2026-10-15.md)。
> **2026-11-03 补记**：第四款「巫师对决」（`games/wizard/`）已按本 SOP 完成阶段 2 本地接入（注册表、`deploy.js` 四款清单、4 个写死清单的测试、共享样式、`/wizard-engine.js` 打包），**未部署**；它是首个需要「烟雾测试上下文」（`smokeContext`，见技术评估 §三）的游戏，可作为 UMD 引擎打包与平台钩子的参照。

> **2026-10-24 复审修订**：对照代码核实后，更正了「新增游戏不用改平台文件」的旧说法——除登记外，还有几处写死了「两款游戏」或只认现有前缀的位置必须同步修改（清单见步骤 7.2），并补充了部署体检、测试、样式、公开回放脱敏、QA 清单等遗漏项。明细见文末「修订记录」。

> 适用对象：在本平台上接入第 N 款游戏的开发者（人类或 Agent）。
> 前置阅读：[技术架构说明_v1.0](技术架构说明_v1.0.md)（尤其 §二 分层边界、§五 游戏层契约）。
> 参考实现：**`games/darkchess/` 与 `games/reversi/` 是两个完整模板**——本 SOP 的每一步都能在其中找到对应代码；暗棋侧重信息遮罩，黑白棋侧重完美信息与双局制。
>
> 总原则：**新增游戏 = 新建 `games/<id>/` 目录 + 在 `games/registry.js` 登记一行 + 同步几处「写死了游戏清单」的位置**。业务逻辑层面——`db.js`、`platform/`、根 `server.js` 的路由与挂载逻辑——不需要为新游戏改；但部署体检（`deploy.js`）、现有测试、共享样式 `public/style.css` 里有写死两款游戏或只认现有前缀的地方，**必须一并改**，完整清单见步骤 7.2；根 `server.js` 只在需要前端引擎打包时才新增代码（步骤 8）。

---

## 0. 设计决策先行（写代码前必须定稿）

先在 `GameDesign/游戏设计/<游戏名>/` 落一份规则/策划文档（如 `<游戏名>规则_v1.0.md`），并明确以下决策——它们决定后面每个文件怎么写：

| 决策项 | 问题 | 现有游戏的选择 |
|---|---|---|
| 游戏 id | 小写字母数字，作目录名/路由段/game_id | `clawclash` / `darkchess` |
| 脚本入口签名 | Agent 脚本导出什么函数？入参/返回值契约？ | `onTurn(me, opponent, game)→move/action` |
| 信息结构 | 完美信息 / 不完美信息（需要遮罩层）/ 同时出手？ | 钳王完美 / 暗战遮罩 |
| 赛制 | 单场几局？怎么合计定胜负？ | 钳王双局 4 分制 / 暗战单场 |
| 思考资源模型 | 只挂钟超时，还是加思考点计量？每手/每回合超时多少？ | 钳王 100 点；两棋类单手至多 3 秒且受本方每局 10 秒余量约束 |
| 随机性 | seed 决定什么（开局分布/回合数/先手）？ | 必须**每场全新 seed**（平台契约：对局非确定性）；每座位独立 RNG（暗战 `initMatchState` 的 `rngOf`、钳王 `engine_quota.js` 的 `deriveRng(seed)`，防共享随机流操纵） |
| 战报形态 | 统一 battles 够不够？专属数据放 ext/blob 还是私有表？ | 钳王、暗战私有表；通用 ext/blob 能力仍可使用 |
| 试玩形态 | 人机试玩怎么交互？内置对手能否浏览器本地跑？ | 见步骤 6/8 |
| 训练对手 | 3 档左右、覆盖「随机/贪婪/一步推演」梯度，烟雾测试与试玩共用 | 保留两款均为 3 名 |
| 名词与文案 | 选手叫什么（棋手/…）？ | manifest `noun` |

> ⚠️ 平台不变量（不要试图偏离，除非改平台并全量回归）：每账号每游戏 1 名选手；先测后存发布；哈希对计分窗口反刷分；全游戏共用同一套 RP 公式与段位；挑战结果只有 win/loss/draw 三态进结算。

---

## 1. 建目录骨架

```
games/<id>/
├── index.js       # manifest（子进程安全！）
├── server.js      # 服务端适配（仅主进程）
├── guide.js       # Agent 指南拼装
├── engine/
│   ├── rules_core.js      # 规则核心（纯函数，UMD）
│   ├── engine.js          # 对局主循环（+单步原语，若试玩/前端要复用）
│   ├── sandbox.js         # vm 沙箱 makeBot(code)
│   ├── training_bots.js   # 训练对手（UMD，若要浏览器本地试玩）
│   ├── smoke.js           # 烟雾测试
│   ├── play_session.js    # 试玩无状态重放（可选，看试玩形态）
│   └── builtins.js        # 内置对手查找 findBuiltin（UMD）
└── public/
    ├── panel.html         # 前端面板片段（data-slot 两段：panel + overlays）
    └── app.js             # 前端插件（IIFE + Platform.registerGame）
```

**开发顺序建议**：engine（可独立单测）→ index.js → guide.js → server.js → public/ → 登记 → 测试。

---

## 2. engine/ —— 对局引擎

硬约束：**整个 engine/ 不得 require `db`/`auth`/`platform` 下含状态的模块**（会被 runner 子进程加载）。

1. **rules_core.js**：纯函数规则核心。若前端需要本地推演（本地落子/本地对局），写成 UMD：
   ```js
   // 文件尾部
   if (typeof module !== 'undefined') module.exports = api;
   else window.<GameId>Rules = api;
   ```
2. **engine.js**：对局主循环 `playMatch(...) → { winner, reason, turns, history, ... }`。**参数形状随游戏而异**：暗战是 `playMatch(bots, seed, maxMatchMs = Infinity, options = {})`；钳王（文件名是 `engine_quota.js`）是 `playMatch(bots, seed, budget, maxMatchMs = Infinity, options = {})`，多一个思考点预算 `budget`。新游戏自定即可，但 `manifest.tasks.challenge` 与 `server.js` 的 `execute` 必须按同一约定调用并取用返回值。要点：
   - winner 用**座位**（如 `'a'|'b'|'draw'`）或颜色表达，由 server.js 换算成 challenger 视角——引擎不知道谁是挑战者；
   - 每座位一个**独立随机流**，由 seed 经不同的异或常数派生（暗战见 `initMatchState` 里的 `rngOf.a / rngOf.b`；钳王是 `engine_quota.js` 的 `deriveRng(seed)`），开局布局另用独立的 `state.rng`，绝不让双方共享一个 `random()`——暗战有测试钉住，见 `test/security-assessment.test.js`；
   - 不完美信息游戏：引擎负责 `buildView` 遮罩后再调 bot 的入口函数，规则核心只管真实棋盘；
   - 防「每手都不超时、整场却拖很久」靠两层兜底：①**每方总计时预算**（两款现有游戏都是 `options.perSideBudgetMs`，默认每方每局累计 10 秒，另限单手至多 3 秒，扣完即判负 `runtime`）；②`manifest.limits.challenge` 的**父进程硬超时**（到点 SIGKILL 子进程，请求回 500）。`maxMatchMs` 只是可选的主动中止参数（超限抛 `MATCH_TIMEOUT`，**不判任何一方负**），两款现行 manifest 都没有传它，别把它当判负手段；
   - 玩家脚本 illegal / runtime（超时）/ error 三类失败即时判负，`reason` 里区分。
   - 若试玩或浏览器本地对局要逐步推进，把主循环拆成**单步原语**（参照 `darkchess/engine/engine.js` 的 initMatchState/stepAction 族），三方（整场对局/试玩重放/浏览器）复用同一套，绝不写两份推进逻辑。
3. **sandbox.js**：`makeBot(code) → { bot, error }`。照抄现有实现的三件事：vm `timeout` 挂钟超时；不注入宿主内置对象；只暴露安全 API 给脚本。每次任务全新上下文（不复用）。
4. **training_bots.js**：3 档训练对手。**只经交给脚本的同一套公开 API 操作**（暗战靠这一点保证训练对手也不能窥视暗子）；若要浏览器本地跑，UMD 化且不依赖 Node-only 模块。
5. **smoke.js**：`runSmokeTests(code) → { passed, failures }`。惯例：3 名训练对手 × 双方座位各 1 = 6 场，**固定种子集**（同代码重复提交结果一致）；只拦 illegal/runtime/error，**不拦「输」**；failures 带对手/座位/种子/原因/回合，Agent 按明细修复。
6. **play_session.js**（可选）：无状态重放试玩。契约：`runPlay(spec, { makeBot, findBuiltin }) → { ok:false, status, error } | { ok:true, payload }`。要点：完整 history 服务端重算校验（不信任客户端附带的判定字段）；随机开局的游戏必须靠 seed 重导（首次响应回传 seed，客户端后续原样带回）；响应只含玩家可见视图。

建议此阶段顺手写规则单测，把规则文档里的官方示例全部钉住。**单测文件放在 `test/<名字>.test.js`**（`node --test` 会自动收录，如暗战的 `test/rules-examples.test.js`、`test/darkchess-regressions.test.js`）；不要照搬根目录 `test_rules.js` 的做法——它是钳王专用的独立脚本，**不在 `npm test` 范围内**，要靠 `npm run test:rules` 单独跑，同类新文件会被默认的全量测试漏掉。

---

## 3. index.js —— manifest

**红线：本文件（及其 require 链）绝不 require db/auth**——runner 子进程经 `games/registry.js` 加载它。

```js
'use strict';
const { playMatch } = require('./engine/engine');
const { makeBot } = require('./engine/sandbox');
const { runSmokeTests } = require('./engine/smoke');
const { runPlay } = require('./engine/play_session');   // 无试玩形态就连同 tasks.play 一起去掉
const { findBuiltin } = require('./engine/builtins');
const { buildGuide } = require('./guide');

const SCORED_LIMIT = 10;

module.exports = {
  id: '<id>',
  name: '<中文名>',
  nameEn: '<英文名>',           // 首页卡片副标题 / 海报占位
  tagline: '<一句话简介>',      // 首页卡片
  noun: '<选手名词>',
  keyParam: '<id>_key',
  idField: '<id>Id',            // 对外 JSON 的 id 字段名
  wrapKey: '<id>',              // info/me/public 响应包装键
  avatarPrefix: '<唯一前缀>',    // ⚠️ 全游戏唯一！保留 ''(钳王)/'d'(暗战)；'p' 是囚徒历史前缀，旧资产/备份未完成处理前禁止复用
  scoredLimit: SCORED_LIMIT,
  leaderboardTtlMs: 15000,
  guidePath: '/games/<id>/agent-guide',   // 新游戏直接用规范路径即可（短路径见步骤 4 aliases）
  guideMarkdown: buildGuide({ scoredLimit: SCORED_LIMIT }),
  client: {
    scripts: ['/games/<id>/app.js'],  // 若有引擎打包，排在 app.js 之前（见步骤 8）
    // 二级导航：壳按此渲染侧栏竖排导航；key 对应 app.js 的 tab 名（showTab 派发），auth:true 项未登录点击弹注册
    nav: [
      { key: '<id>play', label: '试玩' },
      { key: '<id>leaderboard', label: '天梯榜' },
      { key: '<id>mybot', label: '我的<选手名词>', auth: true },
      { key: '<id>guide', label: 'Agent 指南' },
    ],
  },

  limits: {          // 各任务父进程硬超时（ms）——按最坏情况估算再留余量（估算方法见下）
    smoke: 150000,    // 6 局烟雾 × 每局最坏 20s = 120s + 余量（两款现值相同）
    challenge: 30000, // 单场制 1 局：20s + 余量（暗战现值；钳王两局制为 60000）
    play: 30000,      // 试玩单请求推进若干手（两款现值相同）
  },
  tasks: {           // runner 子进程任务；键 = execpool.run 的 kind
    smoke: (t) => runSmokeTests(t.code),
    challenge(t) {
      const { bot: aBot } = makeBot(t.aCode);
      const { bot: bBot } = makeBot(t.bCode);
      if (!aBot || !bBot) return { loadFailed: true };
      return playMatch({ a: aBot, b: bBot }, t.seed);
    },
    play: (t) => runPlay(t.spec, { makeBot, findBuiltin }),  // 试玩形态而定
  },
};
```

**`limits` 怎么估**：`局数 × 每局最坏耗时 + 编译/进程余量（约 25%–50%）`。每局最坏耗时 = 双方每局计时预算之和（两款现有游戏都是 10s + 10s = 20s）：烟雾 6 局 → 120s，取 150000；暗战单场制 1 局 → 20s，取 30000；钳王两局制 → 40s，取 60000。**宁可略大，别偏小**：偏小会让执行池在对局跑完前就 SIGKILL 子进程，请求回 500「执行失败」，Agent 分不清是自己代码的问题还是平台超时，烟雾永远过不了、发不出版本。也别随手拉得很大——执行池默认只有 4 个常驻 worker、等待队列 16、单账号/IP 同时最多 2 个任务（`platform/execpool.js`），一个超长任务会一直占住 worker 到超时。

检查点：
- [ ] `limits` 的每个键与 server.js 里 `execpool.run(gid, kind, …)` 的 kind 一一对应（漏配会直接抛「未注册的执行任务」）。manifest 内部 `tasks` 的每个 kind 都有 `limits`，已由 `test/registry-contract.test.js` 自动校验；与 server.js 里 `execpool.run` 用到的 kind 是否对应，仍需人工核对；
- [ ] `tasks` 的返回值可 JSON 序列化（走 IPC）；
- [ ] `avatarPrefix` 合规：头像文件名是 `<前缀><选手id>.<png|jpg>`（`server.js` 的 `saveAvatarFile`），所以前缀必须是**非空的纯小写字母**，且不等于任何现有前缀。原因：选手 id 是纯数字、钳王的前缀是空串——新前缀若以数字开头（如 `'1'`），`'1'+2` 会与钳王选手 12 的 `12.png` 同名；若是「旧前缀 + 数字」（如暗战 `'d'` 与新的 `'d1'`），`'d1'+2` 会与 `'d'+12` 同名。纯字母前缀不可能出现这两种撞名。已占用/保留：`''`（钳王）、`'d'`（暗战）、`'p'`（囚徒历史前缀，旧资产与备份未处理完前不得复用）、`'r'`（黑白棋）；
- [ ] 前缀合规与唯一性由 `test/registry-contract.test.js` **自动校验**：它遍历全部已登记游戏，新游戏登记后自动被覆盖，违规时全量测试直接变红，信息里会点名是哪个游戏、违反哪条。规则：纯小写字母、除钳王外不得为空、不得占用保留前缀 `'p'`、互不重复、任何前缀都不能等于另一个前缀加数字。不必在游戏自己的测试里重复写；以后若要新增保留前缀，改该测试里的 `RESERVED_AVATAR_PREFIXES`。

---

## 4. server.js —— 服务端适配

模板照抄 `games/darkchess/server.js`（300 行）。分块要点：

**(a) 统一数据层**：
```js
const core = db.gameStore(manifest.id, {});   // 需 ELO 次级排序才传 { rankTiebreak: 'rating' }
```
需要附挂私有数据时展开覆写（如 `listBattles` 附加每场明细），否则直接 `const store = core`。

**(b) 游戏私有表**（若战报核心不够用）：经 `db.db` 句柄 `CREATE TABLE IF NOT EXISTS <id>_xxx`。注意：
- **先 exec 建表、再 prepare 引用它的语句**（node:sqlite 在 prepare 阶段就会报 no such table）；
- 无外键（与现有私有表一致），完整性应用层保证；
- 存 `battle_id` 链接回 battles 行。
轻量数据优先走 `battles.ext`（JSON 标量）/ `battles.blob`（二进制），省一张表；这是平台通用扩展能力。

**(c) 视图族**：
- `battleView/battleListView`（选手视角换算——`persp` 三态）、`leaderboardRow`（id 字段名用 manifest.idField 对应的名字）；
- `agentMatches(player, url)`：Agent 查自己的战绩。`limit` 夹取 1–50（默认 20），**目前没有 offset**；返回的行必须去掉大字段和隐藏信息（暗战把 `game_json` 与 `initial_layout` 置 `undefined`，钳王置空 `game_json`）。注意这里是「展开整行再去掉几列」的写法——私有表以后新增的列会随 `...row` 一起外泄，加列时要回头检查这里；
- `opponentMatches(target, url)`：Agent 侦察对手。分页 `limit`（夹取 1–50，默认 10）+ `offset`，响应带 `total / hasMore / limit / offset`；每行字段用**白名单**逐个列出，不要 `...row` 展开；
- `matchDetail(urlId)`：**公开接口**（不登录就能访问）。查不到返回 `null`（平台回 404）；显式构造返回对象，不要展开数据库整行——否则 `seed`、代码哈希、`game_json` 等内部列会跟着泄露（现有 e2e 测试断言了这三个键不存在）；棋盘与历史必须先过「公开视图」再返回，见下一段。

**公开回放脱敏**：`matchDetail`、`agentMatches` 都是对外输出，而原始对局记录里常有对外不该看到的信息（暗战的暗子真实身份、开局真实布局）。做法：写纯函数把原始棋盘/历史**用白名单重建**成公开视图——只拷贝已知字段、数组做克隆，而不是对原对象 `delete` 敏感字段（这样将来记录里新增的字段默认不会泄露）。完美信息游戏同样要白名单化（只是没有「遮罩」这一步）。参照 `publicDarkBoard / publicDarkHistory / publicClawHistory`，并仿 `test/security-assessment.test.js` 写测试：隐藏信息被遮罩、未知字段被丢弃、坐标数组不与原对象共享引用。这三个现成函数目前放在 `platform/public_replay.js`（历史原因）；**新游戏请把自己的公开视图函数放进 `games/<id>/` 下**（如 `games/<id>/public_view.js`，仅 `server.js` 引用），不要往 `platform/` 里加。

**(d) buildPrompt**：一键复制给 Agent 的 Prompt。必含：选手名/id/段位/版本、完整密钥、指南 URL（`origin + guidePath`）、提交接口（规范路径 `/api/games/<id>/agent/code/submit`）、脚本入口签名一句话、游戏最容易踩的规则坑一句话。

**(e) challenge**（核心）：
```js
const challenge = {
  bodyIdField: 'challenged<IdField大写>',   // 挑战 body 里目标 id 字段名
  async execute({ challenger, challenged, chCode, cdCode, ownerKey }) {
    const matchUrlId = db.urlId();
    const seed = crypto.randomInt(0, 1 << 30);        // 每场全新 seed（平台契约）
    let result;
    try {
      result = await execpool.run('<id>', 'challenge', { aCode: chCode.code, bCode: cdCode.code, seed }, ownerKey);
      if (result && result.loadFailed) return { status: 500, json: { ok: false, error: '代码加载失败' } };
    } catch (e) {
      return { status: e && e.busy ? 503 : 500, json: { ok: false, error: e && e.busy ? '对战执行繁忙，请稍后重试' : '对战执行失败，请重试' } };
    }
    // 座位视角 → 挑战者视角（引擎不知道谁是挑战者，换算在这里做）
    const battleResult = result.winner === 'a' ? 'challenger' : result.winner === 'b' ? 'challenged' : 'draw';
    const chResult = battleResult === 'challenger' ? 'win' : battleResult === 'challenged' ? 'loss' : 'draw';

    const settlement = await settleChallenge({
      ns: manifest.id, challenger, challenged,
      chHash: chCode.code_hash, cdHash: cdCode.code_hash,
      chResult, scoredLimit: manifest.scoredLimit,
      store: {
        getFresh: (id) => store.getById(id),
        getHashPair: (id, my, opp) => store.getHashPair(id, my, opp),
        recordHashPair: (id, my, opp) => store.recordHashPair(id, my, opp),
        applyScored({ chFresh, cdFresh, newChRp, newCdRp, chResult: cr, cdResult }) {
          store.updateStats(chFresh.id, null, newChRp, ...wldInc(cr));      // 无内部分传 null
          store.updateStats(cdFresh.id, null, newCdRp, ...wldInc(cdResult));
        },
        persist({ chFresh, cdFresh, newChRp, newCdRp, scored }) {
          const battleId = store.createBattle({ urlId: matchUrlId, challengerId: chFresh.id, challengedId: cdFresh.id,
            result: battleResult, reason: result.reason,
            chRpDelta: newChRp - chFresh.rp, cdRpDelta: newCdRp - cdFresh.rp,
            scored: scored ? 1 : 0, seed,
            chVer: chCode.version, cdVer: cdCode.version, chHash: chCode.code_hash, cdHash: cdCode.code_hash });
          // + 私有表落库（若有）
        },
      },
    });
    return { status: 200, json: { ok: true, matchUrlId, result: battleResult, /* … */,
      rpChange: { challenger: { from: settlement.fromChRp, to: settlement.newChRp, rank: rankLabel(settlement.newChRp) },
                  challenged: { from: settlement.fromCdRp, to: settlement.newCdRp, rank: rankLabel(settlement.newCdRp) } },
      scored: settlement.scored,
      scoringNote: /* 参照现有游戏的两条文案 */ } };
  },
};
```
不要绕过 `settleChallenge` 自己写结算——锁、锁内重读、计分窗口全在里面，绕过即重蹈并发覆盖事故。

**(f) extraRoutes**：游戏专属路由。惯例三件套：对手清单（训练对手 + 榜单前 20 已发布者）、试玩 `POST /api/games/<id>/play`（IP 频控 120/min；**信任分流**：玩家脚本→execpool，内置/双人→主进程直推 + `makeBot(){ throw }` 守卫）、选手搜索 `GET /api/games/<id>/players/search`。

**(g) aliases**：新游戏一般为空对象即可。若想给指南配短路径（如 `/agent-guide-<id>`），登记 `{ guide: ['/agent-guide-<id>'] }` 并把 manifest.guidePath 指向它。

**(h) module.exports**：`{ store, battleListView, leaderboardRow, buildPrompt, agentMatches, opponentMatches, matchDetail, challenge, aliases, extraRoutes }` —— 缺一不可（路由工厂直接引用）。

---

## 5. guide.js —— Agent 指南

`buildGuide(params) → markdown`。结构照抄现有游戏：

1. 标题 + 一句话定位（顺手排雷：主动澄清最容易被 Agent 误解的规则点，如钳王「与五子棋无关」）；
2. `authSection(keyName)`（平台段落）；
3. 规则要点（浓缩版，别复制整份规则文档）；
4. 坐标/数据表示（**用具体例子钉死索引顺序**——钳王的 `board[x][y]` 说明就是被 Agent 反复读反后加的）；
5. 代码契约：入口签名、入参结构、超时/计量、非法输出判负规则、**对局非确定性**声明；
6. API 一览表（用规范路径 `/api/games/<id>/…`）；
7. 烟雾测试说明（先测后存、只拦崩溃不拦输）；
8. `rankAndAntiFarmSection({ formatLine: '<赛制一句话>', scoredLimit })`（平台段落）;
9. 良好 Agent 行为（revert 止血、侦察、防侦察、推荐循环）。

---

## 6. public/ —— 前端插件

**panel.html**：两个 `data-slot` 顶层节点，壳按槽注入（**二级导航不再写在此**——改由 manifest `client.nav` 声明，壳统一渲染在侧栏）：
```html
<div class="section-panel" data-slot="panel"> …各 tab 面板（id="<前缀>-<tab名>"）… </div>
<div data-slot="overlays"> …本游戏专属弹窗（挂到 body，不随面板隐藏）… </div>
```

**app.js**：整体 IIFE，尾部 `Platform.registerGame({ id, init, onShow, showTab, showMine, onAuthChange })`。要点：

- **DOM 命名空间**：IIFE 只隔离 JS；document 级的 data 属性/class/id 必须带游戏前缀（保留游戏占用：钳王 `tab`/`tab-panel`、暗战 `dqtab`；历史 `ptab` 不作为新游戏模板）。
- **样式与面板显隐（必须动共享的 `public/style.css`）**：游戏页只加载 `/style.css`，现有两款游戏的样式全部写在这个文件里（两份 `panel.html` 里都没有内联 `<style>` 或 `<link>`），所以**新游戏的样式要追加到 `public/style.css`**，同样用游戏前缀做命名空间（暗战是 `dqtab-panel`、`dq-…`、`#dqtab-dqplay …`）。最容易漏的是 `makeTabs({ panelClass, panelPrefix, … })` 的 `panelClass`（如 `xxtab-panel`）——它必须在 `style.css` 里有显隐规则：`.xxtab-panel { display:none; }` 与 `.xxtab-panel.active { display:block; }`（参照文件里 `.tab-panel` / `.dqtab-panel` 两组）。漏了的现象：所有 tab 面板同时显示、叠在一起。
- **二级导航由壳渲染**：`makeTabs(cfg)` 返回的 `show(key)` 注册为插件 `showTab`，供壳侧栏点击派发；`makeTabs` 本身**不再绑导航按钮**（按钮由壳画，登录守卫在壳的 `dispatchNav`）。`client.nav` 的每个 `key` 必须与 `makeTabs` 的 tab 名一致。
- 能复用的都复用壳组件：`makeTabs`（二级 tab 切换）、`renderLeaderboardRows`、`renderVersionList`、`overviewCardHtml`/`accessCardHtml`+`bindAccessCard`、`openCreatePlayer`/`openAvatarEditorShared`、`myPlayer(gid)`、`popup/toast/copyText/apiFetch/esc/avatarHtml/rankLabel`。注册与登录统一由平台壳的共享弹窗处理，游戏插件不渲染邮箱验证横幅。真正要自己写的只有：试玩交互（棋盘渲染/操作）与回放视图。棋类若要试玩终局动效，复用壳样式 `.result-pop`/`.confetti-box`（参照钳王/暗棋，overlay 用带前缀 id）。
- 登录态缓存失效放 `onAuthChange`；建号/换头像后 `await refreshMe()` 再重画。
- **加载时机（MPA）**：本游戏只在自己的页面 `/g/<id>` 下发——服务器组装页面时把 `panel.html` 内联进 `#gameHost`、按 `client.scripts` 注入 `<script>`（面板 DOM 先于脚本存在，app.js 顶层可直接按 id 绑定）；`init()` 由壳在 DOMContentLoaded 后、首次路由前调用一次。tab 深链接：`client.nav[].hash` 为该 tab 的 URL 名（如 `/g/<id>#leaderboard`，缺省=key），无需游戏侧写任何路由代码。
- （可选）首页卡片海报：默认落回壳的通用渐变占位；若要主题化插画，在壳 `gamePosterSvg` 按 `game.id` 加一个分支（参照钳王/暗棋）。

---

## 7. 登记，以及必须同步的平台侧改动

### 7.1 登记

`games/registry.js`：
```js
const ids = ['clawclash', 'darkchess', '<id>'];
```

⚠️ **登记前先自检——注册表是全平台的单点**：所有游戏的 manifest 都在主进程启动时同步 `require`（`server.js` → `games/registry.js`，随后还会 `require('./games/<id>/server')`），每个 runner 子进程启动时也会加载整张注册表。新游戏的 `index.js` / `engine/` / `server.js` 里只要有语法错误、顶层抛错或多余的 `require`，后果就是**整站起不来**（两款老游戏一起下线），runner 子进程则加载即退出、被执行池反复补进程。别留到部署时让体检去拦（那意味着一次停服窗口），本地按顺序做三步：

1. 登记**之前**：`node -e "require('./games/<id>')"`——只加载 manifest + engine + guide；没有任何输出、退出码为 0 才算过；
2. 登记**之后**：`node --test --test-concurrency=1 test/execpool.test.js`——它真起 runner 子进程、带 Node 权限模型加载整张注册表；manifest 链里混进 db 或越出 `platform/`、`games/` 目录的 `require`，会让 runner 加载即崩，这条测试随之失败，终端里能看到 `ERR_ACCESS_DENIED`（2026-10-24 在临时目录实测过）；
3. 再 `node server.js` 本地启动一次：启动日志里「已挂载游戏」应含新游戏名（游戏私有表也在此时建出）。

### 7.2 登记之外，必须同步的位置

「平台零改动」只对业务逻辑成立（`db.js`、`platform/`、根 `server.js` 的路由与挂载逻辑都不用为新游戏改）。下列位置写死了当前游戏清单或只认现有前缀，**必须随新游戏一起改**——它们不是「你的游戏有 bug」，漏改的后果都很具体：

| 位置 | 改什么 | 漏改的后果 |
|---|---|---|
| `games/registry.js` | `ids` 追加新 id（顺序即 `/api/games`、`/api/me` 的输出顺序） | 游戏根本不存在 |
| `deploy.js` 的 `checkHealth` | 部署后体检的期望游戏清单（现为严格等于 `['clawclash','darkchess','reversi','wizard']`，含顺序）加入新 id（详见步骤 10） | 体检判「游戏清单=false」→ 自动回退，新游戏上不了线 |
| 写死两款游戏的现有测试 | 4 个测试文件，逐个列在步骤 9 | 全量测试变红 |
| `public/style.css` | 追加本游戏前缀的面板显隐规则与专属样式（步骤 6） | 所有 tab 面板同时显示 / 没有样式 |
| 根 `server.js` 的打包路由 | **仅**当试玩要在浏览器本地跑内置对手时（步骤 8） | 浏览器拿不到引擎脚本 |
| `public/platform.js` 的 `gamePosterSvg` | 可选：首页卡片的主题海报；不加就回落到通用渐变占位 | 无（只是不好看） |
| 文档与 QA 清单 | 步骤 10、12 | 文档与现实不符，上线门槛无从执行 |

### 7.3 登记后新游戏自动获得

全套 22 条平台 API（`/api/games/<id>/…`）、统一数据层（零 schema 工作）、天梯微缓存、结算与并发保护、指南路由、`/api/me` 里的选手概要、独立游戏页 `/g/<id>`（服务器自动组装，含 tab 级 hash 深链接）、首页卡片与侧栏「当前游戏」入口、二级导航（按 `client.nav`）。前端按页加载（MPA），首页与其它游戏页不会下发新游戏的任何资产；但后端是共享进程、共享注册表，风险见 7.1 的 ⚠️。

---

## 8. （仅当需要）前端引擎打包路由

若试玩要在浏览器本地跑内置对手/本地对局（推荐——零网络、不占执行池），引擎相关文件需 UMD 化并打包下发。当前打包路由硬编码在根 `server.js`（`/game-rules.js`、`/builtin-bots.js`、`/darkchess-bots.js`）——**这是根 `server.js` 里唯一需要为新游戏新增代码的地方**（步骤 7.2 表格里的其它位置不在此列）。做法参照暗战：

```js
// server.js（模仿 DARKCHESS_BOTS_JS 块）
const <ID>_BOTS_JS = [
  '<id>/engine/rules_core.js', '<id>/engine/engine.js',
  '<id>/engine/training_bots.js', '<id>/engine/builtins.js',
].map((f) => fs.readFileSync(path.join(__dirname, 'games', f), 'utf8')).join('\n;\n');
route('GET', '/<id>-bots.js', (req, res) => sendCached(req, res, <ID>_BOTS_JS, 'text/javascript; charset=utf-8', 'no-cache'));
```

规矩：独立路由（别并进共享包，避免其它游戏白下发）；`'\n;\n'` 相接（IIFE 边界）；`no-cache` 协商缓存（规则改动即时生效，防前后端判定漂移）；manifest `client.scripts` 里把它排在 `app.js` **之前**；**玩家上传脚本绝不下发**；打包文件必须能在只有 `window` / `self` 的空环境里冷加载（`test/browser-bundles.test.js` 用 vm 逐个验证，该测试要为新游戏加断言分支，见步骤 9）。

---

## 9. 测试与验收

**自动化**：
- [ ] 两条测试命令都全绿：`node --test --test-concurrency=1`（等价 `npm test`；本机 npm 包装偶发 `spawn EPERM`，直接写 node 命令最稳）**和** `npm run test:rules`（钳王规则脚本，**不在** `npm test` 里，必须单独跑）；
- [ ] **现有测试里写死了「当前恰好这几款游戏」（现为四款），必须同步修改**（前三个登记后立刻变红，第四个在你改 `deploy.js` 体检清单时变红；都不是你的游戏有 bug）：
  - `test/api.e2e.test.js`：`/api/me` 的 `players` 键必须恰好是 `clawclash,darkchess,reversi`（顺序同注册表）——追加新 id；同文件「旧囚徒路径全部退出，旧密钥不能越权」一节里，有个只列了当前游戏的 401 断言循环，建议把新游戏补进去；
  - `test/browser-bundles.test.js`：游戏清单必须恰好是当前注册表顺序，且**按游戏 id 分支断言各自的全局对象**——要给新游戏加自己的分支，并让它冷加载你的打包脚本；
  - `test/retired-data-preservation.test.js`：`/api/games` 的 id 清单必须恰好是当前注册表顺序；
  - `test/deploy-retirement.test.js`：测的是 `deploy.js` 的 `checkHealth`，用例里写死了当前游戏清单，要和步骤 10 的 `deploy.js` 修改一起改；
  - 用 `git grep -nE "clawclash.{1,4}darkchess" -- test deploy.js` 可以找全这类写死的位置（命中里 `test/helpers/retirement-fixture.js` 是造数据的夹具，不是断言，可忽略）；
- [ ] 新增本游戏规则单测，放在 `test/*.test.js`（规则文档官方示例全钉住；参照暗战的 `test/rules-examples.test.js`）。**不要**照搬根目录 `test_rules.js` 的做法——它是钳王专用脚本，不在 `npm test` 范围内，新文件会被默认的全量测试漏掉；
- [ ] 新增「公开视图」单测（步骤 4(c)：隐藏信息被遮罩、未知字段被丢弃、坐标数组被克隆），不完美信息游戏必做；
- [ ] `test/registry-contract.test.js` 会自动校验新游戏的 `avatarPrefix` 与 `limits`（步骤 3 检查点），属于全量测试的一部分——登记后跑全量测试若变红，按提示修 manifest，不需要自己再写这类断言；
- [ ] （建议）在 `test/api.e2e.test.js` 模式上补一条本游戏的注册→建号→提交→挑战冒烟。

**手动清单**（`node server.js` 后过一遍）：
- [ ] 启动日志出现新游戏名；首页出现该游戏卡片（名/英文名/简介，点卡进入）；侧栏「当前游戏」下拉可切到本游戏、竖排二级导航（按 `client.nav`）正常切换、未登录点「我的X」弹注册；
- [ ] 按页加载（MPA）：首页 Network 无本游戏任何资产请求；`/g/<id>` 只下发本游戏面板与脚本；深链接 `/g/<id>#leaderboard` 直达对应 tab、刷新保位；
- [ ] 两步邮箱验证码注册 → 核验建号 → 建选手（名称查重、头像上传/预设）→「我的」页概览/密钥掩码/一键 Prompt；
- [ ] 用 Prompt 里的 key 走 Agent 链路：`code/submit` 烟雾失败（提交个 `throw` 脚本验证 422 明细）→ 提交正常脚本 → v1 发布；
- [ ] 两个账号互相 `challenge`：结果/rpChange/scored 正确；打满 `scoredLimit` 场后转练习赛（`scored:false`）；
- [ ] 天梯榜/公开详情/公开战绩/回放详情；`/games/<id>/agent-guide` 可读；
- [ ] 公开回放脱敏：未登录访问 `/api/games/<id>/match/<场次>`——响应里不得出现隐藏信息、`seed`、代码哈希、`game_json`；用 key 访问 `/api/games/<id>/agent/matches` 与 `…/agent/opponents/<对手id>/matches`——响应里不得出现隐藏信息（不完美信息游戏必查）；
- [ ] 试玩：内置对手 / 玩家脚本 / （若有）双人模式；死循环脚本被超时判负且**主进程仍响应其它请求**；
- [ ] `/api/me` 的 `players.<id>` 出现新游戏概要。

---

## 10. 文档与发布

- [ ] `GameDesign/游戏设计/<游戏名>/<游戏名>规则_v1.0.md` 定稿（若步骤 0 后有改动同步回去）；
- [ ] README「本地版本的两款游戏」表 + 「结构」里的 `games/` 目录树补一行（标题里的「两款」随之改）；
- [ ] [平台系统说明_v1.1](平台系统说明_v1.1.md) 的游戏清单补一行；
- [ ] **QA 清单**：新建 `QA/<游戏名>回归测试清单_v1.0.md`——沿用 [QA/README.md](../../QA/README.md)「使用约定」的条目格式，编号前缀取一个新的大写字母缩写（现有 `PF`=平台、`CC`=钳王、`DQ`=暗战、`RV`=黑白棋，均为两位，别撞），把规则、烟雾、结算、试玩、回放、信息遮罩等核心链路列成 P0 项；并在该 README 的清单表与「编号前缀」行登记。同时更新平台清单里写死当前游戏清单的条目（`PF-ME-01` 的 `players.{clawclash,darkchess,reversi}`「仅三键」、`PF-GAMES-01` 的「3 款游戏」及顺序）。发布前，本游戏清单要与平台、钳王、暗棋、黑白棋四份清单的全部 P0 项一起跑过（见 [AGENTS.md](../../AGENTS.md)「上线前检查清单」）；
- [ ] 其它写死「两款游戏」的文档一并改：项目根 [AGENTS.md](../../AGENTS.md)（「这是什么」的游戏清单、部署第 3 步「`/api/games` 精确两游戏」等）、[更新部署上线指南](../部署运维/更新部署上线指南_v1.0.md) 里体检「精确两游戏」的说明、README「新增一款游戏」段等。用 `git grep -n "两款"` 搜一遍，逐条判断。

**发布**——流程以 [AGENTS.md](../../AGENTS.md)「部署流程」和[更新部署上线指南](../部署运维/更新部署上线指南_v1.0.md)为准，下面只写新增游戏特有的坑：

- [ ] 常规路径不变：推送 Gitee `origin/main`（属对外发布，须先取得主人同意）→ 主人在服务器宝塔终端执行 `CC_GITEE_REPO_URL=git@gitee-clawclash:patrickleaves/clawclash.git bash /root/clawclash-gitee-source/scripts/deploy-from-gitee.sh`（Gitee 已私有，环境变量不能省）。脚本锁定提交、生成 ZIP，由 `deploy.js` 完成一致备份、部署、体检和失败回退；生产目录不直接 `git pull`，低峰期执行。禁止分别复制 DB/WAL/SHM 作为备份（新游戏首次上线时统一表族会自动为其服务，无迁移动作）；
- [ ] **先改 `deploy.js` 的体检清单，否则上线必被回退**：部署后的新版体检（`checkHealth` 的 `requireNew`）要求 `/api/games` 的 id 清单**严格等于**当前注册表顺序（当前为 `['clawclash','darkchess','reversi','wizard']`）。再新增游戏后清单会变成四项，体检判「游戏清单=false」，**自动回退成【回退成功】，新游戏上不了线**。所以要把新 id 加进期望清单（顺序与 `registry.ids` 一致），并同步 `test/deploy-retirement.test.js`。这属于「动了 `deploy.js` 本身」：部署指南要求**先在本地假目录演练、演练通过才能发布**（命令见 AGENTS.md「部署流程」）；
- [ ] **选定「新版本证据」**：体检里的指南标记只查**暗战**指南（固定访问 `/games/darkchess/agent-guide`）。本次若没改暗战指南，标记命中就证明不了新代码在跑——改用「`/api/games` 精确清单含新 id」加「外网访问 `/games/<id>/agent-guide` 返回 200 且含新游戏标题」作证据，写进部署记录；部署前先记基线（该路径此时应为 404）。需要覆盖标记时用 `CC_GUIDE_MARKER`；
- [ ] 部署包必须仍含 `deploy-retired-prisoner.json`：`deploy.js` 预检目前无条件校验这份囚徒退出清单（缺失或不匹配就【中止】），别在改动里误删；囚徒退出收尾后若脚本调整，以脚本现状为准；
- [ ] `deploy.js` 里的「必备文件」检查（预检的 `need`、解压后的存在检查）只列了两款老游戏的 `server.js`，不会拦住新游戏；想把新游戏也列为必备文件可酌情追加，**不是必须**。

---

## 11. 常见陷阱清单（历史踩坑汇总）

| # | 陷阱 | 后果 | 规避 |
|---|---|---|---|
| 1 | manifest（或其 require 链）引了 db/auth | runner 子进程打开 SQLite / 被权限模型拦（ERR_ACCESS_DENIED）| index.js 顶部注释写明「子进程安全」；只 require engine 与 guide |
| 2 | `avatarPrefix` 与现有游戏重复，或以数字开头 / 是「旧前缀+数字」 | 跨游戏同 id 选手头像互相覆盖（文件名 = 前缀 + 选手 id） | 非空纯小写字母 + 全局唯一（步骤 3 检查点）；已占用 `''`（钳王）、`'d'`（暗战）、`'r'`（黑白棋），保留 `'p'`；由 `test/registry-contract.test.js` 自动校验（登记后跑全量测试即可发现） |
| 3 | 私有表先 prepare 后建表 | 启动即崩（no such table） | `db.db.exec(CREATE TABLE…)` 在所有 prepare 之前 |
| 4 | 绕过 settleChallenge 手写结算 | 并发挑战互相覆盖丢分（复盘文档里那个事故） | 一律走 `settleChallenge`，差异只经 store 回调注入 |
| 5 | 挑战响应把引擎座位（a/b）直接返给用户 | 前端/Agent 视角混乱 | server.js 里统一换算成 challenger/challenged 与 win/loss/draw |
| 6 | 双方共享同一个 `game.random` | 脚本可通过消耗随机流操纵对手的随机决策 | 每座位独立随机流（暗战 `rngOf.a/b`、钳王 `deriveRng(seed)`），并写测试钉住（参照 `test/security-assessment.test.js`） |
| 7 | 试玩把玩家脚本放主进程跑 | 不可信代码逃出隔离 | 信任分流 + `makeBot(){ throw }` 守卫（照抄现有实现） |
| 8 | 试玩响应泄露隐藏信息（暗子/剩余回合数） | 玩家开图作弊 | play_session 只回遮罩视图；对 bot 隐藏的信息对试玩客户端同样隐藏 |
| 9 | 前端 DOM 选择器不带游戏前缀 | 误伤其它游戏面板（DOM 全站共享） | data 属性/class/id 全部加前缀；新前缀与保留游戏及仍存在的历史资产前缀不同 |
| 10 | UMD 打包文件直接 `+` 拼接 | 前一 IIFE 的 `)(…)` 与后一 `(function` 连成调用，加载即炸 | 以 `'\n;\n'` 相接（照抄 server.js 现有打包块） |
| 11 | `limits` 漏配某 kind | `execpool.run` 直接 reject「未注册的执行任务」 | limits 与 server.js 里用到的 kind 一一核对 |
| 12 | 烟雾用随机种子 | 同一份代码时过时不过，Agent 无法收敛 | 固定种子集（同代码重复提交结果一致） |
| 13 | 烟雾顺带拦「输棋」 | Agent 首版弱脚本永远发不出去 | 只拦 illegal/runtime/error |
| 14 | guideMarkdown 里写 legacy 风格路径 | 新游戏没有 legacy 别名，Agent 404 | 指南/Prompt 一律用 `/api/games/<id>/…` 规范路径 |
| 15 | 登记了新游戏，却没改写死当前游戏清单的位置 | 全量测试变红；部署后体检「游戏清单=false」→ 自动回退 | 按步骤 7.2 表格逐项改（尤其 `deploy.js` 体检清单与 4 个测试文件） |
| 16 | `matchDetail` / `agentMatches` 原样返回原始对局记录 | 隐藏信息（暗子身份、真实开局）或内部字段（`seed`、代码哈希）对外泄露 | 白名单重建公开视图，函数放 `games/<id>/`，并写脱敏单测（步骤 4(c)） |
| 17 | `makeTabs` 的 `panelClass` 没在 `public/style.css` 里加显隐规则 | 所有 tab 面板同时显示、叠在一起 | 步骤 6：成对追加 `.xxx-panel` 与 `.xxx-panel.active` |
| 18 | `limits` 照抄小数字，或估算偏小 | 烟雾/对局被 SIGKILL，请求回 500，Agent 永远发不出版本 | 步骤 3 公式：局数 × 每局最坏耗时 + 余量 |
| 19 | 规则单测写在 `test_rules.js` 一类不在 `npm test` 里的脚本 | 默认全量测试漏掉，「测试全绿」形同虚设 | 放进 `test/*.test.js`；发布前两条测试命令都跑 |

> #15–#19 是 2026-10-24 复审时对照代码补充的，来自核实而非真实接入时的事故。

---

## 12. 交付定义（Definition of Done）

全部满足才算接入完成：

1. `games/<id>/` 五件套齐备，registry 登记，登记前后的三项自检（步骤 7.1）通过；
2. 平台侧改动**仅限步骤 7.2 表格所列**（registry、`deploy.js` 体检清单、写死游戏清单的测试、`style.css`；打包路由仅在步骤 8 需要时），`db.js` 与 `platform/` 零改动；
3. 两条测试命令都全绿（`node --test --test-concurrency=1` 与 `npm run test:rules`），本游戏规则单测放在 `test/*.test.js` 且被收录；
4. §9 手动清单全过，含「死循环脚本不拖垮主进程」与「计分窗口耗尽转练习赛」两个关键项；
5. §10 文档与 QA 清单更新完毕（含本游戏自己的 P0 回归清单）；
6. 部署前置项完成：`deploy.js` 体检清单已更新并通过本地假目录演练，「新版本证据」已选定（步骤 10）；
7. 一名真实 Agent（拿一键 Prompt 冷启动）能在不询问人类的情况下走通「读指南 → 提交过烟雾 → 发起挑战 → 读回放」全链路——这是最终验收标准。

---

## 修订记录

- **2026-10-24 第三款游戏接入后的同步更新**：黑白棋（`games/reversi/`）按本 SOP 完成接入，本文随之更新：参考实现补 `reversi`；`avatarPrefix` 已占用列表补 `'r'`；`deploy.js` 期望清单与 4 个测试文件的描述改为三款（`clawclash`、`darkchess`、`reversi`）；把「恰好两款游戏」的措辞改为「当前注册表顺序」。黑白棋本身的双局制、自动停一手、公开回放脱敏和前端 rv 命名空间可作为新增游戏的对照样例。
- **2026-10-24 复审修订**（对照 `deploy.js`、`platform/`、`games/`、`public/`、`test/` 现状逐条核实后修订；只改本文档，未改任何代码）：
  1. 总原则、步骤 7、交付定义：不再声称「平台文件零改动」，改为列出必须同步的位置（步骤 7.2）；登记前后加三项自检，并把「不拖累其它游戏」限定为前端按页加载；
  2. 步骤 10：补充 `deploy.js` 体检清单必须同步修改并先演练、新版本证据的选法、`deploy-retired-prisoner.json` 校验、QA 清单与其它文档的同步；
  3. 步骤 9：列出写死两款游戏的 4 个测试文件；规则单测改放 `test/*.test.js`；两条测试命令都要跑；新增公开视图与回放脱敏的核对项；
  4. 步骤 6：补 `public/style.css` 的面板显隐规则与专属样式要求；
  5. 步骤 4(c)：补公开回放脱敏要求（白名单重建、函数放 `games/<id>/`），并按暗战/钳王真实代码更正 `agentMatches`、`opponentMatches`、`matchDetail` 的契约；
  6. 步骤 3：`limits` 模板数字改为两款现值并给出估算公式；补 `avatarPrefix` 合规规则（含撞名推导）；
  7. 步骤 2：`playMatch` 签名随游戏而异；整场超时的两层兜底；规则单测的存放位置；
  8. 复审时顺带更正的三处小错：随机流函数名（原文 `deriveRng(seed, seat)` 并不存在，实为暗战 `rngOf` / 钳王 `deriveRng(seed)`）、README 表名（原文「当前游戏」，实为「本地版本的两款游戏」）、manifest 模板里 `tasks.play` 用到却没 `require` 的 `runPlay` / `findBuiltin`；
  9. 陷阱清单：更新 #2、#6，新增 #15–#19（来自对照代码的核实，不是真实接入时的事故）；
  10. 同日补充：新增 `test/registry-contract.test.js`，遍历注册表自动校验 `avatarPrefix` 与 `limits`；步骤 3、9 与陷阱 #2 随之由「没有自动校验、需自己加断言」改为「已自动校验」。同时更正 AGENTS.md、README、更新部署上线指南、平台系统说明、技术架构说明、QA 平台清单里「零改动 / 恰好两款游戏」的说法。

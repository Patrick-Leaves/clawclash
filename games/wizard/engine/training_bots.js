'use strict';
// 巫师对决训练对手（规则 §16.2）与通用决斗策略。
// 与 Agent 脚本完全同一套契约：只读 onTurn(me, opponent, game) 的公开视图，坐标已翻转成「自己在左半场」。
// makeDuelist() 是能驾驭任意本命咒组合的通用策略：老练决斗者用它，离线平衡模拟也用它操纵双方。
// 每场对局都要用 make() / makeDuelist() 新建实例（实例里记着对手上一帧的位置）。
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./spellbook'), require('./engine'));
  else root.WizardTrainingBots = factory(root.WizardSpellbook, root.WizardEngine);
})(typeof self !== 'undefined' ? self : this, function (S, E) {
  const WIZ_R = 0.4;
  const CONTROL = ['stun', 'hang', 'petrify', 'dance'];   // 让对手动不了的状态
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const ready = (me, id) => me.spells.some((s) => s.id === id && s.cooldown === 0);
  const readyOf = (me, book, pred) => me.spells.filter((s) => s.cooldown === 0 && pred(book[s.id], s.id));
  const canCast = (me) => !me.casting && !me.locked && me.shield === 0 && me.status.disarm === 0 && me.status.silence === 0;

  // 对手被控制（动不了）还剩多少秒
  function controlLeft(opp) {
    return Math.max(...CONTROL.map((k) => opp.status[k] || 0));
  }

  // 预判：对手 t 秒后的位置（夹在对手活动范围内）
  function lead(opp, vel, t, stage) {
    return [clamp(opp.pos[0] + vel[0] * t, stage.oppX[0], stage.oppX[1]), clamp(opp.pos[1] + vel[1] * t, stage.y[0], stage.y[1])];
  }

  // 一个咒从现在念到命中大约要多久
  function timeToHit(sp, from, to) {
    let t = sp.chant;
    if (sp.type === 'proj') t += dist(from, to) / sp.speed;
    if (sp.flight) t += sp.flight;
    return t;
  }

  function inRange(sp, me, target) {
    const d = dist(me.pos, target);
    if (sp.type === 'cone') return d <= sp.radius + WIZ_R - 0.2;
    if (sp.range) return d <= sp.range + WIZ_R - 0.2;
    return true;
  }

  // ---------- 通用决斗策略 ----------
  function makeDuelist(opts = {}) {
    let lastOpp = null;
    let strafe = 1;
    const aggression = opts.aggression ?? 1;

    function clashBid(me, opp, clash) {
      const left = 6 - clash.round;              // 含本回合还剩几回合
      const myMax = clash.myTotal + Math.min(me.focus, 3 * left);
      const oppMax = clash.oppTotal + Math.min(opp.focus, 3 * left);
      if (myMax <= clash.oppTotal) return 0;     // 已经追不上，别白花
      if (myMax > oppMax) return Math.min(3, me.focus);
      return Math.min(clash.round >= 4 ? 3 : 2, me.focus);
    }

    // 找出最紧急的威胁并给出躲避方向
    function threat(me, opp, game) {
      const book = game.spellbook, rules = game.rules;
      let best = null;
      const consider = (time, move, severity) => { if (!best || time < best.time) best = { time, move, severity }; };
      const c = opp.casting;
      if (c && c.aim) {
        const sp = book[c.spell];
        if (sp.type === 'beam' && rules.beamHits(opp.pos, c.aim, me.pos, sp.range)) {
          // 沿垂直于光束的方向离开：往离光束线更远、且有空间的一侧
          const dy = c.aim[1] - opp.pos[1], dx = c.aim[0] - opp.pos[0];
          let perp = [-dy, dx];
          const side = (me.pos[0] - opp.pos[0]) * perp[0] + (me.pos[1] - opp.pos[1]) * perp[1];
          if (side < 0) perp = [dy, -dx];
          if ((me.pos[1] > 5.2 && perp[1] > 0) || (me.pos[1] < 0.8 && perp[1] < 0)) perp = [-perp[0], -perp[1]];
          consider(c.releaseIn, perp, sp.level);
        }
        if (sp.type === 'cone' && dist(me.pos, opp.pos) < sp.radius + 1) consider(c.releaseIn, [-1, 0], sp.level);
      }
      for (const p of game.projectiles) {
        if (p.owner !== 'opponent') continue;
        const eta = rules.projectileEta(p, me.pos);
        if (eta === null || eta > 1.2) continue;
        let perp = [-p.vel[1], p.vel[0]];
        const rel = [me.pos[0] - p.pos[0], me.pos[1] - p.pos[1]];
        if (rel[0] * perp[0] + rel[1] * perp[1] < 0) perp = [-perp[0], -perp[1]];
        if ((me.pos[1] > 5.2 && perp[1] > 0) || (me.pos[1] < 0.8 && perp[1] < 0)) perp = [-perp[0], -perp[1]];
        consider(eta, perp, book[p.spell] ? book[p.spell].level : 3);
      }
      for (const z of game.zones) {
        const r = z.radius + WIZ_R + 0.3;
        const d = dist(me.pos, z.center);
        if (d > r) continue;
        if (z.spell === 'blast' && z.owner !== 'opponent') continue;
        const away = d > 0.01 ? [me.pos[0] - z.center[0], me.pos[1] - z.center[1]] : [0, me.pos[1] < 3 ? 1 : -1];
        consider(z.spell === 'blast' ? z.landsIn : 0, away, 3);
      }
      return best;
    }

    function chooseAttack(me, opp, game, vel) {
      const book = game.spellbook, stage = game.stage;
      if (!canCast(me)) return null;
      const oppShielded = opp.shield > 0;
      const oppGuarded = !!(opp.guardian && opp.guardian.charges > 0);
      const blockable = (sp) => sp.type === 'beam' || sp.type === 'proj' || sp.type === 'cone';
      // 护壁挡一切可挡攻击；守护兽在时只用一级咒去磨掉抵挡次数，二、三级可挡咒先留着
      const blockedByShield = (sp) => blockable(sp) && (oppShielded || (oppGuarded && sp.level >= 2));
      const aimFor = (sp) => {
        if (sp.type === 'beam' || sp.type === 'cone') return lead(opp, vel, sp.chant, stage);
        if (sp.type === 'area') return lead(opp, vel, sp.chant + (sp.flight || 0), stage);
        return lead(opp, vel, timeToHit(sp, me.pos, opp.pos), stage);
      };
      const ok = (id) => {
        const sp = book[id];
        if (sp.type === 'self' || sp.type === 'summon') return false;
        if (blockedByShield(sp)) return false;
        const aim = aimFor(sp);
        if (!inRange(sp, me, aim)) return false;
        if (id === 'hellfire' && dist(me.pos, aim) < sp.radius + 2.2) return false;   // 别把火海放到自己脚边
        return true;
      };
      const cast = (id) => ({ spell: id, aim: aimFor(book[id]) });

      // 1) 打断：对手在念二、三级咒，我的快咒来得及先到
      const c = opp.casting;
      if (c && book[c.spell].level >= 2) {
        const fast = readyOf(me, book, (sp, id) => sp.level === 1 && sp.dmg > 0 && ok(id))
          .map((s) => s.id).sort((x, y) => timeToHit(book[x], me.pos, opp.pos) - timeToHit(book[y], me.pos, opp.pos));
        const id = fast.find((x) => timeToHit(book[x], me.pos, opp.pos) < c.releaseIn);
        if (id) return cast(id);
      }
      // 2) 连招：对手被控制，剩余时间够我的绝招命中
      const ctl = controlLeft(opp);
      if (ctl > 0) {
        const big = readyOf(me, book, (sp, id) => sp.level === 3 && (sp.damage > 0 || sp.tickDamage > 0) && ok(id))
          .map((s) => s.id).filter((id) => timeToHit(book[id], me.pos, opp.pos) <= ctl + 0.15)
          .sort((x, y) => book[y].damage - book[x].damage);
        if (big.length) return cast(big[0]);
      }
      // 3) 控制：对手没被控制时，用控制咒创造窗口
      if (ctl === 0) {
        const ctrl = readyOf(me, book, (sp, id) => (id === 'petrify' || id === 'hang' || id === 'silence' || id === 'dance' || id === 'impede') && ok(id));
        if (ctrl.length && game.random() < 0.8 * aggression) return cast(ctrl[0].id);
      }
      // 4) 绝招
      const l3 = readyOf(me, book, (sp, id) => sp.level === 3 && ok(id));
      if (l3.length && game.random() < 0.6 * aggression) return cast(l3[Math.floor(game.random() * l3.length)].id);
      // 5) 主战咒
      const l1 = readyOf(me, book, (sp, id) => sp.level === 1 && ok(id));
      if (l1.length) return cast(l1[Math.floor(game.random() * l1.length)].id);
      return null;
    }

    function chooseSupport(me, opp, game, danger) {
      const book = game.spellbook;
      if (!canCast(me) && !(me.status.disarm > 0 || me.status.silence > 0)) return null;
      // 止咒令：被封咒 / 缴械 / 定身 / 重减速 / 流血时解除
      if (ready(me, 'dispel') && !me.casting && !me.locked && me.shield === 0) {
        const s = me.status;
        if (s.disarm > 0.5 || s.silence > 0.5 || s.bleed > 0.5 || (s.slow.time > 0.8 && s.slow.factor <= 0.5)) return { spell: 'dispel' };
      }
      if (!canCast(me)) return null;
      // 护壁：威胁马上到、来不及躲，而且不是一级小咒
      if (danger && ready(me, 'shield') && danger.time <= 0.35 && danger.severity >= 2) return { spell: 'shield' };
      // 守护兽：没有迫在眉睫的威胁时召唤
      if (ready(me, 'guardian') && !me.guardian && (!danger || danger.time > 1.2) && game.random() < 0.5) return { spell: 'guardian' };
      return null;
    }

    // 走位：有「就绪（或快就绪）却够不着对手」的咒语时上前，否则退回后场；纵向不停折返以躲光束
    function cruise(me, opp, game) {
      const book = game.spellbook, stage = game.stage;
      const d = dist(me.pos, opp.pos);
      const reach = (sp) => (sp.type === 'cone' ? sp.radius : sp.range || Infinity) + WIZ_R - 0.2;
      const needCloser = me.spells.some((s) => s.cooldown <= 0.6 && reach(book[s.id]) < d);
      const wantX = needCloser ? stage.myX[1] - 0.6 : 5.2;
      if (me.pos[1] > stage.y[1] - 0.6) strafe = -1;
      else if (me.pos[1] < stage.y[0] + 0.6) strafe = 1;
      else if (game.random() < 0.18) strafe = -strafe;
      const dx = Math.abs(wantX - me.pos[0]) > 0.3 ? Math.sign(wantX - me.pos[0]) * 0.6 : 0;
      return [dx, strafe];
    }

    return {
      name: 'duelist',
      onTurn(me, opp, game) {
        if (game.clash) return { focus: clashBid(me, opp, game.clash) };
        const vel = lastOpp ? [(opp.pos[0] - lastOpp[0]) / 0.3, (opp.pos[1] - lastOpp[1]) / 0.3] : [0, 0];
        lastOpp = opp.pos.slice();
        const danger = threat(me, opp, game);
        let move = danger && danger.time <= 1.0 ? danger.move : cruise(me, opp, game);
        if (me.casting) return { move };
        const support = chooseSupport(me, opp, game, danger);
        if (support) return { move, cast: support };
        const attack = chooseAttack(me, opp, game, vel);
        return attack ? { move, cast: attack } : { move };
      },
    };
  }

  // ---------- 见习巫师：随机走动，随机挑一个能用的咒对准你当前位置 ----------
  function makeApprentice() {
    return {
      name: 'apprentice',
      onTurn(me, opp, game) {
        if (game.clash) return { focus: Math.floor(game.random() * 2) };
        const move = [game.random() - 0.5, game.random() - 0.5];
        if (!canCast(me) || game.random() > 0.35) return { move };
        const avail = me.spells.filter((s) => s.cooldown === 0);
        if (!avail.length) return { move };
        const s = avail[Math.floor(game.random() * avail.length)];
        const sp = game.spellbook[s.id];
        if (sp.type === 'self' || sp.type === 'summon') return { move, cast: { spell: s.id } };
        return { move, cast: { spell: s.id, aim: opp.pos.slice() } };
      },
    };
  }

  // ---------- 莽撞决斗者：压到中线，总挑级别最高的可用咒对准你 ----------
  function makeReckless() {
    return {
      name: 'reckless',
      onTurn(me, opp, game) {
        if (game.clash) return { focus: Math.min(3, me.focus) };
        const move = [Math.sign(8.0 - me.pos[0]) * (Math.abs(8.0 - me.pos[0]) > 0.3 ? 1 : 0), Math.sign(opp.pos[1] - me.pos[1]) * 0.5];
        if (!canCast(me)) return { move };
        const avail = me.spells.filter((s) => s.cooldown === 0).sort((x, y) => y.level - x.level);
        for (const s of avail) {
          const sp = game.spellbook[s.id];
          if (sp.type === 'self' || sp.type === 'summon') return { move, cast: { spell: s.id } };
          if (s.id === 'hellfire' && dist(me.pos, opp.pos) < sp.radius + 2.2) continue;
          if (inRange(sp, me, opp.pos)) return { move, cast: { spell: s.id, aim: opp.pos.slice() } };
        }
        return { move };
      },
    };
  }

  const TRAINING = [
    { id: 'apprentice', name: '见习巫师', spells: ['stun', 'fireball', 'shield', 'petrify', 'guardian', 'blast'], make: makeApprentice },
    { id: 'reckless', name: '莽撞决斗者', spells: ['tickle', 'cleave', 'impede', 'silence', 'hang', 'hellfire'], make: makeReckless },
    { id: 'veteran', name: '老练决斗者', spells: ['disarm', 'frost', 'dispel', 'dance', 'shatter', 'shadowblade'], make: () => makeDuelist() },
  ];

  function spellsForTraining(def, version, seed) {
    if (version !== S.THREE_SPELL_RULES_VERSION) return def.spells;
    // 抽签使用独立的随机流，双方互换座位时仍用同一阵容。
    const random = E.mulberry32((seed ^ 0x0B071E57) >>> 0);
    return S.drawThreeSpells((count) => Math.floor(random() * count));
  }

  return { TRAINING, spellsForTraining, makeDuelist, makeApprentice, makeReckless };
});

'use strict';
// 巫师对决咒语参数表（规则 §六）。时间单位：帧（0.1 秒）；长度单位：毫格；速度：每帧毫格（规则里的「格/秒」× 100）。
// 参数表按规则版本号保存：上线后调数值时新增一版，旧对局按记录的版本号重放（技术评估 §5.2）。
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.WizardSpellbook = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const V1 = {
    // —— 一级·主战咒 ——
    stun: { level: 1, type: 'beam', name: '昏雷咒', chant: 3, cd: 20, dmg: 8, status: { stun: 5 } },
    disarm: { level: 1, type: 'beam', name: '缴杖咒', chant: 3, cd: 40, dmg: 5, status: { disarm: 15 } },
    tickle: { level: 1, type: 'proj', name: '痒笑咒', chant: 3, cd: 15, dmg: 6, speed: 1000, radius: 200, range: 18000, knock: 1000 },
    fireball: { level: 1, type: 'proj', name: '炎弹咒', chant: 3, cd: 20, dmg: 10, speed: 900, radius: 250, range: 12000 },
    frost: { level: 1, type: 'proj', name: '霜冻咒', chant: 3, cd: 25, dmg: 6, speed: 1100, radius: 200, range: 18000, slow: { factor: 500, ticks: 20 } },
    cleave: { level: 1, type: 'cone', name: '裂风咒', chant: 3, cd: 20, dmg: 9, radius: 5000 },
    // —— 二级·控场咒 ——
    shield: { level: 2, type: 'self', name: '护壁咒', chant: 0, cd: 60, duration: 15 },
    petrify: { level: 2, type: 'beam', name: '石缚咒', chant: 6, cd: 60, dmg: 0, status: { petrify: 20 } },
    impede: { level: 2, type: 'proj', name: '阻滞咒', chant: 6, cd: 50, dmg: 4, speed: 800, radius: 600, range: 18000, knock: 2000, wallBonus: 6, slow: { factor: 300, ticks: 20 } },
    silence: { level: 2, type: 'beam', name: '噤声咒', chant: 6, cd: 70, dmg: 0, status: { silence: 25 } },
    dispel: { level: 2, type: 'self', name: '止咒令', chant: 3, cd: 60, radius: 1500 },
    dance: { level: 2, type: 'proj', name: '乱舞咒', chant: 6, cd: 60, dmg: 0, speed: 900, radius: 250, range: 18000, status: { dance: 20 } },
    // —— 三级·绝招 ——
    shatter: { level: 3, type: 'proj', name: '碎裂咒', chant: 12, cd: 90, dmg: 26, speed: 700, radius: 350, range: 18000 },
    blast: { level: 3, type: 'area', name: '爆燃咒', chant: 9, cd: 90, dmg: 20, flight: 10, radius: 1500 },
    shadowblade: { level: 3, type: 'beam', name: '无影刃', chant: 9, cd: 90, dmg: 12, range: 7000, bleed: { dmg: 3, every: 5, times: 4 } },
    guardian: { level: 3, type: 'summon', name: '守护兽召唤', chant: 9, cd: 140, duration: 60, charges: 3,
      charge: { dmg: 10, speed: 800, radius: 500, range: 18000, knock: 2000 } },
    hang: { level: 3, type: 'beam', name: '倒悬咒', chant: 9, cd: 100, dmg: 4, status: { hang: 20 } },
    hellfire: { level: 3, type: 'area', name: '魔焰', chant: 12, cd: 120, duration: 40, radius: 1500, tickDmg: 6, every: 5, spreadEvery: 10, spreadDist: 500 },
  };

  // 第 2 版（2026-11-03）：按「原著感优先、禁止必胜/必败」重调，依据见平衡报告第 2 轮。
  // 与被替换的第 1 版相比：昏雷咒变成短吟唱的真打断技；痒笑咒是连续的短眩晕小控；
  // 守护兽从 3 层护盾变成「挡两次小咒或一次大招 + 冲撞」；护壁、止咒令变成每局一两次的关键技。
  const V2 = {
    // —— 一级·主战咒 ——
    stun: { level: 1, type: 'beam', name: '昏雷咒', chant: 3, cd: 30, dmg: 3, status: { stun: 5 } },
    disarm: { level: 1, type: 'beam', name: '缴杖咒', chant: 3, cd: 50, dmg: 6, status: { disarm: 15 } },
    tickle: { level: 1, type: 'proj', name: '痒笑咒', chant: 3, cd: 12, dmg: 7, speed: 1000, radius: 200, range: 18000, knock: 0, status: { stun: 4 } },
    fireball: { level: 1, type: 'proj', name: '炎弹咒', chant: 3, cd: 20, dmg: 10, speed: 900, radius: 250, range: 12000 },
    frost: { level: 1, type: 'proj', name: '霜冻咒', chant: 3, cd: 25, dmg: 10, speed: 1100, radius: 200, range: 18000, slow: { factor: 500, ticks: 20 } },
    cleave: { level: 1, type: 'cone', name: '裂风咒', chant: 3, cd: 20, dmg: 11, radius: 5000 },
    // —— 二级·控场咒 ——
    shield: { level: 2, type: 'self', name: '护壁咒', chant: 0, cd: 80, duration: 10 },
    petrify: { level: 2, type: 'beam', name: '石缚咒', chant: 6, cd: 60, dmg: 0, status: { petrify: 15 } },
    impede: { level: 2, type: 'proj', name: '阻滞咒', chant: 6, cd: 50, dmg: 6, speed: 800, radius: 600, range: 18000, knock: 2000, wallBonus: 6, slow: { factor: 300, ticks: 20 } },
    silence: { level: 2, type: 'beam', name: '噤声咒', chant: 6, cd: 70, dmg: 0, status: { silence: 36 } },
    dispel: { level: 2, type: 'self', name: '止咒令', chant: 3, cd: 80, radius: 1500 },
    dance: { level: 2, type: 'proj', name: '乱舞咒', chant: 6, cd: 60, dmg: 0, speed: 900, radius: 250, range: 18000, status: { dance: 24 } },
    // —— 三级·绝招 ——
    shatter: { level: 3, type: 'proj', name: '碎裂咒', chant: 12, cd: 90, dmg: 30, speed: 700, radius: 350, range: 18000 },
    blast: { level: 3, type: 'area', name: '爆燃咒', chant: 9, cd: 90, dmg: 22, flight: 8, radius: 1500 },
    shadowblade: { level: 3, type: 'beam', name: '无影刃', chant: 9, cd: 90, dmg: 14, range: 9000, bleed: { dmg: 4, every: 5, times: 4 } },
    guardian: { level: 3, type: 'summon', name: '守护兽召唤', chant: 12, cd: 300, duration: 30, charges: 2,
      charge: { dmg: 10, speed: 800, radius: 500, range: 18000, knock: 2000 } },
    hang: { level: 3, type: 'beam', name: '倒悬咒', chant: 9, cd: 100, dmg: 4, status: { hang: 28 } },
    hellfire: { level: 3, type: 'area', name: '魔焰', chant: 12, cd: 120, duration: 40, radius: 1500, tickDmg: 5, every: 5, spreadEvery: 10, spreadDist: 500 },
  };

  // 规则 3 只缩减本命咒数量，沿用第 2 版的咒语参数。
  const THREE_SPELL_RULES_VERSION = 3;
  const RULES = {
    1: { book: V1, spellsPerLevel: 2 },
    2: { book: V2, spellsPerLevel: 2 },
    [THREE_SPELL_RULES_VERSION]: { book: V2, spellsPerLevel: 1 },
  };
  for (const book of [V1, V2]) for (const [id, s] of Object.entries(book)) s.id = id;
  // 现行参数表与低层引擎默认值，供已有六咒调用方及离线工具使用。
  const LATEST = 2;

  function rules(version) {
    if (!Object.hasOwn(RULES, version)) throw new Error('未知的规则版本：' + version);
    return RULES[version];
  }

  function isRulesVersion(version) {
    return Number.isInteger(version) && Object.hasOwn(RULES, version);
  }

  function book(version) {
    return rules(version).book;
  }

  // 按级别列出代号（固定顺序，抽取与统计共用）
  function idsOfLevel(version, level) {
    const spells = book(version);
    return Object.keys(spells).filter((id) => spells[id].level === level);
  }

  function drawThreeSpells(randomIndex) {
    return [1, 2, 3].map((level) => {
      const pool = idsOfLevel(THREE_SPELL_RULES_VERSION, level);
      return pool[randomIndex(pool.length)];
    });
  }

  function validateSpells(version, list, spellbook = book(version)) {
    const expected = rules(version).spellsPerLevel;
    const count = expected * 3;
    if (!Array.isArray(list) || list.length !== count || new Set(list).size !== count) {
      throw new Error(`本命咒必须是 ${count} 个不重复的咒语`);
    }
    const perLevel = [0, 0, 0, 0];
    for (const id of list) {
      if (typeof id !== 'string' || !Object.hasOwn(spellbook, id)) throw new Error('本命咒包含未知咒语');
      perLevel[spellbook[id].level]++;
    }
    if (perLevel[1] !== expected || perLevel[2] !== expected || perLevel[3] !== expected) {
      throw new Error(`本命咒必须每级恰好 ${expected} 个`);
    }
  }

  // 试验参数表：在某一版基础上深度覆盖部分参数（只给离线平衡模拟用；正式对局只用已登记的版本）
  function derive(baseVersion, overrides) {
    const merge = (base, over) => {
      const out = Array.isArray(base) ? base.slice() : { ...base };
      for (const [k, v] of Object.entries(over || {})) {
        out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
      }
      return out;
    };
    const base = book(baseVersion);
    for (const id of Object.keys(overrides || {})) if (!base[id]) throw new Error('未知咒语：' + id);
    const out = {};
    for (const [id, s] of Object.entries(base)) out[id] = merge(s, overrides && overrides[id]);
    return out;
  }

  return { LATEST, THREE_SPELL_RULES_VERSION, isRulesVersion, book, idsOfLevel, drawThreeSpells, validateSpells, derive };
});

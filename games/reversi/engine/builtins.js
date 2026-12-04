'use strict';
// 内置试玩对手（训练棋手）的统一查找接口，供试玩功能使用（可信代码，非用户上传脚本）。
// 服务器的试玩与脚本校验共用训练棋手定义。
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory(require('./training_bots'));
  else root.ReversiBuiltins = factory(root.ReversiTraining);
})(typeof self !== 'undefined' ? self : this, function (tb) {
  const { TRAINING_BOTS } = tb;

  function findBuiltin(id) {
    const def = TRAINING_BOTS.find((d) => d.id === id);
    return def ? def.make() : null;
  }

  return { findBuiltin };
});

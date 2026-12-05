'use strict';

const { randomBytes } = require('node:crypto');

const unavailable = () => ({ ok: false, status: 404, error: '试玩对局已结束或过期，请重新开局' });

function createPlaySessions({ idleMs, maxAgeMs, maxSessions, maxPerOwner, now = Date.now }) {
  const entries = new Map();

  function expired(entry, at) {
    return entry.closed || at >= entry.deadline || (!entry.busy && at >= entry.idleDeadline);
  }

  function create(owner, state) {
    const at = now();
    let owned = 0;
    for (const [id, entry] of entries) {
      if (expired(entry, at) && !entry.busy) entries.delete(id);
      else if (entry.owner === owner) owned++;
    }
    if (owned >= maxPerOwner) return { ok: false, status: 429, error: '试玩对局数已达上限，请先退出一局' };
    if (entries.size >= maxSessions) return { ok: false, status: 503, error: '试玩人数较多，请稍后再试' };

    const sessionId = randomBytes(24).toString('base64url');
    entries.set(sessionId, {
      owner, state, revision: 0, retry: null, busy: false, closed: false,
      deadline: at + maxAgeMs, idleDeadline: at + idleMs,
    });
    return { ok: true, sessionId, revision: 0 };
  }

  async function step(owner, sessionId, revision, requestKey, advance) {
    const entry = entries.get(sessionId);
    const at = now();
    if (!entry || entry.owner !== owner) return unavailable();
    if (expired(entry, at)) {
      if (!entry.busy) entries.delete(sessionId);
      return unavailable();
    }
    if (!Number.isSafeInteger(revision) || revision < 0 ||
        typeof requestKey !== 'string' || requestKey.length === 0 || requestKey.length > 2048) {
      return { ok: false, status: 400, error: '试玩请求格式不正确' };
    }
    if (entry.busy) return { ok: false, status: 409, error: '正在处理上一项操作，请稍后重试' };
    if (revision === entry.revision - 1 && requestKey === entry.retry?.key) {
      entry.idleDeadline = at + idleMs;
      return entry.retry.response;
    }
    if (revision !== entry.revision) return { ok: false, status: 409, error: '操作已过期，请按当前棋局继续' };

    entry.busy = true;
    try {
      const result = await advance(entry.state);
      const completed = now();
      if (expired(entry, completed)) return unavailable();
      if (!result.ok) return result;
      entry.state = result.state;
      entry.revision++;
      entry.idleDeadline = completed + idleMs;
      const response = { ok: true, revision: entry.revision, value: result.value };
      entry.retry = { key: requestKey, response };
      return response;
    } catch (error) {
      // The caller may have modified its state before an unexpected error.
      entry.closed = true;
      throw error;
    } finally {
      entry.busy = false;
      if (expired(entry, now())) entries.delete(sessionId);
    }
  }

  function close(owner, sessionId) {
    const entry = entries.get(sessionId);
    if (!entry || entry.owner !== owner || entry.closed) return false;
    entry.closed = true;
    if (!entry.busy) entries.delete(sessionId);
    return true;
  }

  return { create, step, close };
}

module.exports = { createPlaySessions };

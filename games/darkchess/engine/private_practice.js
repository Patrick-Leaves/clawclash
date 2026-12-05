'use strict';

const { randomInt } = require('node:crypto');
const core = require('./rules_core');
const {
  actionsEqual, buildView, fogBoard, legalActionsForSeat, mulberry32, otherSeat, stepAction, stepPass,
} = require('./engine');
const { presentationFrame } = require('./presentation');

const MAX_TURNS = 4000;
const nextRandom = () => randomInt(2 ** 32) / (2 ** 32);

function newPrivatePractice() {
  return {
    board: core.initBoard(nextRandom), colorOf: {}, phase: 'determining', pendingFlips: [],
    turnSeat: randomInt(2) === 0 ? 'a' : 'b', turnNumber: 1, noCaptureCount: 0,
    history: [], lastWasPass: false, status: null,
  };
}

function advancePrivatePractice(snapshot, spec, action, { makeBot, findBuiltin }) {
  const local = spec.mode === 'local';
  const humanSeat = local ? null : spec.humanSeat;
  const botSeat = local ? null : otherSeat(humanSeat);
  const state = {
    ...snapshot, colorOf: { ...snapshot.colorOf }, pendingFlips: snapshot.pendingFlips.slice(),
    history: snapshot.history.slice(), rng: nextRandom,
    rngOf: { a: mulberry32(randomInt(2 ** 32)), b: mulberry32(randomInt(2 ** 32)) },
  };
  const frames = [];
  let status = state.status;
  if (action) {
    if (status) return { ok: false, status: 409, error: '本局已经结束' };
    if (!local && state.turnSeat !== humanSeat) return { ok: false, status: 409, error: '当前不是你的回合' };
    const selected = legalActionsForSeat(state, state.turnSeat).find(move => actionsEqual(move, action));
    if (!selected) return { ok: false, status: 400, error: '这一步不能走' };
    status = stepAction(state, state.turnSeat, selected);
    frames.push(presentationFrame(state, selected));
  }

  const opponent = spec.opponent;
  let bot = null;
  while (!status) {
    if (state.history.length >= MAX_TURNS) {
      status = { over: true, winner: 'draw', reason: 'draw' };
      break;
    }
    const legal = legalActionsForSeat(state, state.turnSeat);
    if (!legal.length) {
      status = stepPass(state);
      frames.push(presentationFrame(state, null));
      continue;
    }
    if (local || state.turnSeat === humanSeat) break;
    if (!bot) {
      bot = opponent.kind === 'bot' ? makeBot(opponent.code).bot : findBuiltin(opponent.id);
      if (!bot) return { ok: false, status: 500, error: '棋手脚本加载失败' };
    }
    const view = buildView(state, state.turnSeat);
    let decision;
    try { decision = bot.onTurn(view.me, view.opponent, view.game); }
    catch (error) {
      status = { over: true, winner: humanSeat, reason: error?.timeout ? 'runtime' : 'error' };
      break;
    }
    const selected = legal.find(move => actionsEqual(move, decision));
    if (!selected) {
      status = { over: true, winner: humanSeat, reason: 'illegal' };
      break;
    }
    status = stepAction(state, state.turnSeat, selected);
    frames.push(presentationFrame(state, selected));
  }

  const { rng, rngOf, ...next } = state;
  next.status = status;
  const { phase, colorOf, counts } = presentationFrame(state, null);
  return {
    ok: true, state: next,
    value: {
      ok: true, mode: spec.mode, opponent: opponent?.name ?? null,
      humanSeat, botSeat, toMoveSeat: status ? null : state.turnSeat,
      phase, colorOf, board: fogBoard(state.board), counts, noCaptureCount: state.noCaptureCount,
      history: state.history, frames, legalActions: status ? [] : legalActionsForSeat(state, state.turnSeat),
      status: { ...(status || { over: false }), turns: state.history.length },
    },
  };
}

module.exports = { newPrivatePractice, advancePrivatePractice };

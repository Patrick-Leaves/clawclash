'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { fork } = require('node:child_process');
const { liveSpells, liveAppearances, rulesVersion } =
  require('../巫师对决全量手绘_2026-11-26/performance-live.cjs');
const Engine = require('../../games/wizard/engine/engine');
const Book = require('../../games/wizard/engine/spellbook');

const host = '127.0.0.1';
const root = path.resolve(__dirname, '../..');

async function startLoopback({ replaySteps } = {}) {
  if (replaySteps !== undefined) assert.ok(Number.isInteger(replaySteps) && replaySteps > 0 && replaySteps <= 900);
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(SMTP_|SESSION_SECRET$|EMAIL_VERIFICATION)/.test(key)) delete env[key];
  }
  Object.assign(env, { PORT: '0', DB_PATH: ':memory:', NODE_ENV: 'test', SESSION_SECRET: 'wizard-qa-local-only' });
  const args = ['--serve'];
  if (replaySteps !== undefined) args.push('--replay-steps=' + replaySteps);
  const child = fork(__filename, args, { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let errors = '';
  child.stderr.on('data', part => { errors += part; });
  async function stop() {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await exited;
  }
  try {
    const port = await new Promise((resolve, reject) => {
      function finish(fn, value) {
        clearTimeout(timer);
        child.off('message', ready).off('exit', premature).off('error', failed);
        fn(value);
      }
      const ready = message => finish(resolve, message.port);
      const premature = () => finish(reject, Error('本机短测服务提前退出。' + errors));
      const failed = error => finish(reject, error);
      const timer = setTimeout(() => finish(reject, Error('本机短测服务启动超时。' + errors)), 20_000);
      child.once('message', ready).once('exit', premature).once('error', failed);
    });
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    return { base: 'http://' + host + ':' + port, pid: child.pid, inMemory: true, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

// The account and loadout are fictional. Everything outside these exact,
// read-only API fixtures is handled by the normal server. Browser routing
// would disable the HTTP cache, including for unregistered URLs.
function fixtures(replaySteps) {
  const me = { id: 1, name: '本机巫师甲', currentVersion: 1, status: 'published', rp: 100, wins: 1, losses: 0, draws: 0, avatar: 'preset:1' };
  const replay = replaySteps === undefined ? null
    : require('../巫师对决全量手绘_2026-11-26/performance-workload.cjs').makeFullReplay({ maxTicks: replaySteps }).replay;
  const appearance = replay?.appearances.a ?? liveAppearances.a;
  const spellbook = Engine.publicBook(Book.book(rulesVersion));
  const entries = [
    ['/api/me', { ok: true, account: { id: 1, nickname: '本机验收' }, players: { wizard: me } }],
    ['/api/games/wizard/me', { ok: true, wizard: me }],
    ['/api/games/wizard/players/1/spells', { ok: true, guardian: appearance.guardian,
      spells: (replay?.spells.a ?? liveSpells).map(id => ({ id, ...spellbook[id] })) }],
    ['/api/games/wizard/players/1/appearance', { ok: true, ...appearance }],
    ['/api/games/wizard/me/versions', { ok: true, versions: [] }],
    ['/api/games/wizard/me/matches', { ok: true, battles: [{ matchUrlId: 'local900', opponentName: '本机巫师乙', result: 'win', reason: 'time' }] }],
  ];
  if (replay) entries.push(['/api/games/wizard/match/local900', { ok: true, replayAvailable: true, replay,
    challengerName: me.name, challengedName: '本机巫师乙' }]);
  return new Map(entries.map(([url, value]) => [url, Buffer.from(JSON.stringify(value))]));
}

function serveLoopback() {
  assert.equal(process.env.DB_PATH, ':memory:');
  assert.equal(process.env.NODE_ENV, 'test');
  assert.ok(process.send);
  const create = http.createServer;
  const replayArgument = process.argv.find(arg => arg.startsWith('--replay-steps='));
  const responses = fixtures(replayArgument === undefined ? undefined : Number(replayArgument.slice('--replay-steps='.length)));
  http.createServer = function (listener) {
    http.createServer = create;
    const server = create.call(http, (req, res) => {
      const body = req.method === 'GET' && responses.get(req.url.split('?')[0]);
      if (!body) return listener(req, res);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      res.end(body);
    });
    const listen = server.listen;
    server.listen = function (_port, ready) {
      return listen.call(server, 0, host, () => {
        assert.equal(server.address().address, host);
        ready();
        process.send({ port: server.address().port });
      });
    };
    return server;
  };
  require('../../server');
}

if (require.main === module && process.argv.includes('--serve')) serveLoopback();
module.exports = { startLoopback };

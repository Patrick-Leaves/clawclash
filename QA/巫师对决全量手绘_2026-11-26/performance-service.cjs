'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const host = '127.0.0.1';
const root = path.resolve(__dirname, '../..');
const readyPrefix = 'wizard-qa-loopback ';

async function startLoopbackApp(test) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(SMTP_|SESSION_SECRET$|EMAIL_VERIFICATION)/.test(key)) delete env[key];
  }
  Object.assign(env, { PORT: '0', DB_PATH: ':memory:', NODE_ENV: 'test', SESSION_SECRET: 'wizard-qa-local-only' });
  const child = spawn(process.execPath, [__filename, '--serve'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stderr.on('data', part => { logs += part; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.kill();
    await exited;
  };
  test.after(stop);
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('本机临时性能服务启动超时。' + logs)), 20_000);
    let buffered = '';
    const finish = (fn, value) => { clearTimeout(timer); fn(value); };
    child.once('error', error => finish(reject, error));
    child.once('exit', () => finish(reject, Error('本机临时性能服务提前退出。' + logs)));
    child.stdout.on('data', part => {
      buffered += part;
      const line = buffered.split(/\r?\n/).find(text => text.startsWith(readyPrefix));
      if (!line || !/\n/.test(buffered.slice(buffered.indexOf(line)))) return;
      finish(resolve, Number(line.slice(readyPrefix.length)));
    });
  });
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
  return { base: 'http://' + host + ':' + port, pid: child.pid, inMemory: true, stop };
}

function serveLoopback() {
  assert.equal(process.env.DB_PATH, ':memory:');
  const create = http.createServer;
  http.createServer = function (...args) {
    http.createServer = create;
    const server = create.apply(http, args);
    const listen = server.listen;
    server.listen = function (_port, ready) {
      return listen.call(server, 0, host, () => {
        assert.equal(server.address().address, host);
        ready();
        console.log(readyPrefix + server.address().port);
      });
    };
    return server;
  };
  require('../../server');
}

if (require.main === module && process.argv.includes('--serve')) serveLoopback();
module.exports = { startLoopbackApp };

'use strict';

// Run the same two legal Chrome fixtures through each named local revision.
// The HTTP response is served by that revision's real server and a disposable DB.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '../..');
const fixturePath = 'QA/巫师对决资源返修_2026-11-17/chrome-legal-loadouts.cjs';
const fixtureSource = fs.readFileSync(path.join(root, fixturePath));
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const git = (args, options) => execFileSync('git', args, { cwd: root, maxBuffer: 32 * 1024 * 1024, ...options });

function neededFile(file) {
  return ['server.js', 'auth.js', 'db.js', 'ratelimit.js', 'test/helpers/app.js',
    'test/helpers/wizard-full-scenarios.js', 'test/helpers/wizard-presentation-storage.js'].includes(file) ||
    /^platform\/[^/]+\.js$/.test(file) ||
    /^games\/(?:registry\.js|[^/]+\/[^/]+\.js|[^/]+\/engine\/.*\.js)$/.test(file) ||
    /^games\/wizard\/public\/[^/]+\.js$/.test(file) ||
    /^games\/wizard\/public\/resources\/[^/]+\/http-whitelist\.json$/.test(file);
}

function exportRevision(revision, directory) {
  const files = git(['ls-tree', '-rz', '--name-only', revision], { encoding: 'utf8' }).split('\0').filter(neededFile);
  const archive = git(['archive', '--format=tar', revision, '--', ...files]);
  execFileSync('tar', ['-xf', '-', '-C', directory], { input: archive });
  const fixture = path.join(directory, fixturePath);
  fs.mkdirSync(path.dirname(fixture), { recursive: true });
  fs.writeFileSync(fixture, fixtureSource, { flag: 'wx' });
}

function seedFixtureDatabase(file, fixtures) {
  const db = new DatabaseSync(file);
  try {
    const addAccount = db.prepare('INSERT INTO accounts VALUES(?,?,?,?,?,?)');
    const addPlayer = db.prepare('INSERT INTO players(game_id,id,account_id,name,created_at) VALUES(?,?,?,?,?)');
    const addMatch = db.prepare(`
      INSERT INTO wizard_matches(match_url_id,challenger_player_id,challenged_player_id,ch_code_version,cd_code_version,
        ch_code_hash,cd_code_hash,rules_version,winner,reason,ticks,left_seat,ch_hp,cd_hp,ch_spells,cd_spells,
        end_hash,decision_log,rng_log,meta_json,seed,played_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    fixtures.forEach(({ style, replay }, index) => {
      const a = index * 2 + 1;
      const b = a + 1;
      for (const [seat, id] of [['a', a], ['b', b]]) {
        addAccount.run(id, `本机样例${id}`, `wizard-${id}@example.test`, 'unused-local-fixture', 1, 0);
        addPlayer.run('wizard', id, id, replay.names[seat], 0);
      }
      const winner = { a: 'challenger', b: 'challenged' }[replay.winner] || 'draw';
      addMatch.run(style + '900', a, b, 1, 1, 'fixture-a', 'fixture-b', replay.version, winner, replay.reason, replay.ticks,
        replay.leftSeat, replay.hp.a, replay.hp.b, JSON.stringify(replay.spells.a), JSON.stringify(replay.spells.b),
        replay.endHash, JSON.stringify(replay.decisionLog), JSON.stringify(replay.rngLog),
        JSON.stringify({ maxTicks: replay.maxTicks, seatDrawn: replay.seatDrawn, appearances: replay.appearances }), 5, 0);
    });
  } finally {
    db.close();
  }
}

async function inspect(directory, revision) {
  const moduleAt = relative => require(path.join(directory, relative));
  const { startApp } = moduleAt('test/helpers/app');
  const { captureReplay, makeSpellScenario, makeVisualReplay } = moduleAt('test/helpers/wizard-full-scenarios');
  const { summarize } = moduleAt('test/helpers/wizard-presentation-storage');
  const Engine = moduleAt('games/wizard/engine/engine');
  const Book = moduleAt('games/wizard/engine/spellbook');
  const Presentation = moduleAt('games/wizard/public/presentation');
  const { SPELL_NAME, SPELL_COLOR, STATUS_TEXT } = moduleAt('games/wizard/public/render').WizardRender;
  const historyFile = path.join(directory, 'games/wizard/public/snapshot-history.js');
  const createSnapshotHistory = fs.existsSync(historyFile) ? require(historyFile).create : undefined;
  const { workload } = moduleAt(fixturePath);
  const index = moduleAt('games/wizard/public/resource-index');
  const fixtures = ['pixel', 'handpainted'].map(style => ({ style, ...workload(index, style) }));
  // The two fixed-seat workload fixtures have empty RNG logs. A separate legal
  // replay exercises the actual seat draw and dance's random movement.
  const danceBot = castDance => ({ onTurn(me, opponent, game) {
    if (game.tick < 27) return { move: [1, 0] };
    if (game.tick === 30 && castDance) return { cast: { spell: 'dance', aim: opponent.pos } };
    return {};
  } });
  const dance = makeVisualReplay(Engine.playMatch({ a: danceBot(true), b: danceBot(false) }, 5, {
    version: 2, maxTicks: 900, spells: makeSpellScenario('dance').replay.spells, log: true, timing: false,
  }));
  assert.equal(dance.seatDrawn, true);
  assert.equal(dance.rngLog.length, 10);
  assert.equal(dance.stats.spell.dance.hit, 1);
  fixtures.push({ style: 'random', replay: dance, releases: ['dance'] });
  const callbacks = [];
  let app;
  try {
    app = await startApp({ after: callback => callbacks.push(callback) });
    seedFixtureDatabase(app.dbFile, fixtures);
    const cases = [];
    for (const { style, replay, selection, releases } of fixtures) {
      assert.equal(replay.endHash, { pixel: '77c3422f', handpainted: 'fc3ead83', random: 'd9383ecc' }[style]);
      const response = await fetch(app.base + '/api/games/wizard/match/' + style + '900');
      assert.equal(response.status, 200);
      const published = await response.json();
      assert.equal(published.integrityOk, true);
      assert.equal(published.replayAvailable, true);
      assert.equal(published.ticks, 900);
      const { replay: publicReplay, ...publicSummary } = published;
      const exposedKeys = ['version', 'leftSeat', 'spells', 'decisionLog', 'rngLog', 'maxTicks', 'seatDrawn', 'endHash', 'appearances'];
      assert.deepEqual(publicReplay, Object.fromEntries(exposedKeys.map(key => [key, replay[key]])));
      assert.equal(publicSummary.leftSeat, replay.leftSeat);
      assert.deepEqual(publicSummary.hp, { challenger: replay.hp.a, challenged: replay.hp.b });
      assert.equal(publicSummary.winner, { a: 'challenger', b: 'challenged' }[replay.winner] || 'draw');
      assert.equal(publicSummary.reason, replay.reason);
      const recalculated = Engine.replayFrom(publicReplay);
      const resultKeys = ['winner', 'reason', 'failedSeat', 'ticks', 'leftSeat', 'maxTicks', 'version',
        'spells', 'hp', 'damage', 'hits', 'stats', 'endHash'];
      const resultOf = result => Object.fromEntries(resultKeys.map(key => [key, result[key]]));
      assert.deepEqual(resultOf(recalculated), resultOf(replay));
      const { events, steps, initial } = captureReplay(publicReplay);
      assert.equal(steps.length, 900);
      const playback = summarize({
        createTrack: record => Presentation.createTrack(record, {
          createSnapshotHistory, spellbook: Engine.publicBook(Book.book(replay.version)),
          names: SPELL_NAME, colors: SPELL_COLOR, statusText: STATUS_TEXT, appearances: replay.appearances,
        }),
      }, replay);
      cases.push({
        style, selection, releases, ticks: replay.ticks, endHash: replay.endHash, ruleOutcome: resultOf(replay),
        fixtureSha256: hash(replay), logSha256: hash([replay.decisionLog, replay.rngLog]),
        publicResponseStatus: response.status, publicSummary, publicResponseSha256: hash(published),
        decisionLog: { entries: replay.decisionLog.length, sha256: hash(publicReplay.decisionLog) },
        rngLog: { entries: replay.rngLog.length, sha256: hash(publicReplay.rngLog) },
        captureEvents: { entries: events.length, sha256: hash(events) }, capturedStepsSha256: hash([initial, ...steps]),
        playback,
      });
    }
    return { revision, compactHistoryEnabled: Boolean(createSnapshotHistory), cases };
  } finally {
    for (const callback of callbacks.reverse()) await callback();
    if (app) assert.equal(fs.existsSync(app.dir), false, 'Temporary test database directory was left behind');
  }
}

async function main() {
  const revisions = process.argv.length > 2 ? process.argv.slice(2) : ['6c7c81d', 'ba2d772'];
  assert.ok(revisions.length >= 2, 'Pass at least two local revisions to compare');
  assert.ok(revisions.every(ref => /^[0-9a-f]{7,40}$/.test(ref) || ref === 'HEAD'), 'Pass local commit IDs or HEAD');
  const matrix = [];
  const tempRoot = fs.realpathSync(os.tmpdir());
  const tempPrefix = 'claw-wizard-parity-';
  for (const ref of revisions) {
    const revision = git(['rev-parse', ref + '^{commit}'], { encoding: 'utf8' }).trim();
    const directory = fs.mkdtempSync(path.join(tempRoot, tempPrefix));
    const resolvedDirectory = fs.realpathSync(directory);
    assert.equal(path.dirname(resolvedDirectory), tempRoot);
    assert.ok(path.basename(resolvedDirectory).startsWith(tempPrefix));
    try {
      exportRevision(revision, resolvedDirectory);
      matrix.push(await inspect(resolvedDirectory, revision));
    } finally {
      assert.equal(fs.realpathSync(directory), resolvedDirectory, 'Temporary revision directory changed before cleanup');
      fs.rmSync(resolvedDirectory, { recursive: true, force: true });
      assert.equal(fs.existsSync(resolvedDirectory), false, 'Temporary revision directory was left behind');
    }
  }
  for (const { revision, cases } of matrix.slice(1)) assert.deepEqual(cases, matrix[0].cases, 'Replay parity changed at ' + revision);
  console.log(JSON.stringify({ node: process.version, seed: 5, fixtureSourceSha256: crypto.createHash('sha256').update(fixtureSource).digest('hex'),
    complete: true, comparisonIdentical: true,
    cleanup: { temporaryServersStopped: true, temporaryDatabaseDirectoriesRemoved: true, revisionDirectoriesRemoved: true },
    playbackScope: 'Track/Director values with the shipped spell definitions, names, colors and status labels. Chrome Canvas and actual asset selection are verified by their separate runner.',
    revisions: matrix.map(({ revision, compactHistoryEnabled }) => ({ revision, compactHistoryEnabled })),
    identicalCases: matrix[0].cases }, null, 2));
}

main().catch(error => { console.error(error); process.exitCode = 1; });

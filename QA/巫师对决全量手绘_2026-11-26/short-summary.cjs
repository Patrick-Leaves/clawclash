'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { makeScenes } = require('./scenes.cjs');

function summarize(report) {
  const byId = new Map(report.replays.map(row => [row.id, row]));
  const materials = Object.groupBy(makeScenes().filter(row => row.group !== 'accepted'),
    row => row.group + '/' + row.material);
  const coverage = Object.fromEntries(Object.entries(materials).map(([id, scenes]) => {
    const relevant = scenes.filter(scene => byId.has(scene.id));
    const missing = relevant.flatMap(scene => {
      const byName = new Map(byId.get(scene.id).points.map(point => [point.expected.name, point]));
      return scene.points.filter(expected => {
        const observed = byName.get(expected.name);
        const traits = ['type', 'material', 'stage', 'seat', 'stateKey', 'aimBand', 'facing', 'direction', 'pose', 'leg',
          'requiresEventId', 'absentProjectile', 'charges'];
        return !observed?.passed || traits.some(key => JSON.stringify(observed.expected[key]) !== JSON.stringify(expected[key]));
      })
        .map(point => scene.id + '/' + point.name);
    });
    const expected = relevant.reduce((sum, row) => sum + row.points.length, 0);
    return [id, { recordedScenes: relevant.length, completedReplays: relevant.filter(row =>
      byId.get(row.id).final?.includes('与记录一致')).length, expectedScenes: scenes.length,
      passedPoints: expected - missing.length, checkedPoints: expected,
      missingPoints: missing, absentScenes: scenes.filter(row => !byId.has(row.id)).map(row => row.id) }];
  }));
  const failed = report.checks.filter(row => !row.passed);
  const live = report.live.map(row => ({
    profile: row.profile, spell: row.spell, canvasReleased: row.cleared,
    actorPainted: row.actor?.motion?.artStyle === 'handpainted' && !!row.actor?.draw,
    actorCastPainted: row.point?.castingActor?.motion?.artStyle === 'handpainted' &&
      !!row.point?.castingActor?.draw && !!row.point?.release,
    spellOrGuardianPainted: row.point?.effect?.motion?.artStyle === 'handpainted' && !!row.point?.effect?.draw,
  }));
  return { chrome: report.chrome, smoke: report.smoke, shortCasesOnly: report.shortCasesOnly,
    checkSummary: { passed: report.checks.length - failed.length, failed: failed.length, errors: report.errors.length },
    screenshots: report.screenshots.length, checkedImages: Object.keys(report.images).length,
    coverage, live, failed, errors: report.errors };
}

if (require.main === module) {
  const combine = process.argv.includes('--combine');
  const files = process.argv.slice(2).filter(arg => arg !== '--combine');
  if (!files.length) throw Error('请提供至少一份 browser.json.gz 的路径');
  const records = files.map(file => {
    const source = path.resolve(file);
    const report = JSON.parse(gunzipSync(fs.readFileSync(source)));
    return { source, report };
  });
  const runs = records.map(({ source, report }) => ({ source, ...summarize(report) }));
  if (combine) {
    const replayEntries = records.flatMap(({ report }) => report.smoke ? [] : report.replays);
    const replays = Array.from(new Map(replayEntries.map(row => [row.id, row])).values());
    const live = records.flatMap(({ report }) => report.smoke ? [] : report.live);
    const newest = records.at(-1).report;
    const combined = summarize({ ...newest, smoke: false, replays, live, checks: [], errors: [],
      images: Object.assign({}, ...records.map(({ report }) => report.images)),
      screenshots: records.flatMap(({ report }) => report.screenshots) });
    console.log(JSON.stringify({ coverage: combined.coverage, live: combined.live, runs }, null, 2));
  } else {
    console.log(JSON.stringify(runs, null, 2));
  }
}

module.exports = { summarize };

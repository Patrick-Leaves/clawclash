'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const sourcePath = 'games/wizard/public/presentation.js';
const outputPath = path.join(__dirname, 'presentation-candidate.js');
const baselineSha256 = 'da30d29c7462d554a2865eab67eb3949efa5619d8f17a502ec79ea02bc7d1fe4';
const candidateSha256 = '50b2b1ee0202e5fd383defb19e878e4a9e73cf3defe6fe8bfd89257dfd82bc32';

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function replaceOnce(source, anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, 'Baseline source changed at a candidate patch anchor');
  return source.replace(anchor, replacement);
}

let source = execFileSync('git', ['show', `ca8692a:${sourcePath}`], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
});
assert.equal(sha256(source), baselineSha256, 'Unexpected ca8692a presentation.js content');

source = replaceOnce(source,
  `    const archive = options.createSnapshotHistory?.(initial.finalSnapshot);\n`,
  `    const archive = options.createSnapshotHistory?.(initial.finalSnapshot);\n`
    + `    const eventActors = archive ? new Map() : null;\n`
    + `    let eventActorStep, eventActorSelection, eventActorRevision;\n`);

source = replaceOnce(source,
  `    function eventActor(event, seat, assetSelection) {\n`
    + `      return actorAt(seat, event.sceneMs, 0, Math.min(event.stepTick + 1, steps.length), assetSelection);\n`
    + `    }`,
  `    function eventActor(event, seat, assetSelection) {\n`
    + `      const key = event.stepTick * 2 + (seat === 'b' ? 1 : 0);\n`
    + `      if (eventActors?.has(key)) return eventActors.get(key);\n`
    + `      const actor = actorAt(seat, event.sceneMs, 0, Math.min(event.stepTick + 1, steps.length), assetSelection);\n`
    + `      if (!eventActors || eventActors.size >= 32) return actor;\n`
    + `      const { action, worldPos, screen, bodyBounds, visualTransform } = actor;\n`
    + `      const geometry = { action, worldPos, screen, bodyBounds, visualTransform };\n`
    + `      eventActors.set(key, geometry);\n`
    + `      return geometry;\n`
    + `    }`);

source = replaceOnce(source,
  `          const attachedActor = isContact(event) && event.targetSeat ? eventActor(event, event.targetSeat, assetSelection) : actors[attachedSeat];\n`
    + `          const item = { ...effect, color: effect.color || color, eventId: event.eventId, castId: event.castId, time: age, life,\n`
    + `            actorSeat: caster, targetSeat: attachedSeat, bodyBounds: attachedActor?.bodyBounds };`,
  `          const historical = isContact(event) && event.targetSeat;\n`
    + `          const attachedActor = historical ? eventActor(event, event.targetSeat, assetSelection) : actors[attachedSeat];\n`
    + `          const bodyBounds = historical && eventActors ? { ...attachedActor.bodyBounds } : attachedActor?.bodyBounds;\n`
    + `          const item = { ...effect, color: effect.color || color, eventId: event.eventId, castId: event.castId, time: age, life,\n`
    + `            actorSeat: caster, targetSeat: attachedSeat, bodyBounds };`);

source = replaceOnce(source,
  `            blastBodyBounds = hits.length ? eventActor(hits[0], hits[0].targetSeat, assetSelection).bodyBounds : actors[caster].bodyBounds;`,
  `            blastBodyBounds = hits.length ? eventActor(hits[0], hits[0].targetSeat, assetSelection).bodyBounds : actors[caster].bodyBounds;\n`
    + `            if (eventActors && hits.length) blastBodyBounds = { ...blastBodyBounds };`);

source = replaceOnce(source,
  `      const index = Math.min(steps.length, Math.floor(sceneMs / STEP_MS));\n`,
  `      const index = Math.min(steps.length, Math.floor(sceneMs / STEP_MS));\n`
    + `      // Historical poses use the event boundary and no director clock. Scope\n`
    + `      // reuse to the displayed step and the current selection/fallback revision.\n`
    + `      if (eventActors && (eventActorStep !== index || eventActorSelection !== assetSelection || eventActorRevision !== assetSelection?.revision)) {\n`
    + `        eventActors.clear();\n`
    + `        eventActorStep = index;\n`
    + `        eventActorSelection = assetSelection;\n`
    + `        eventActorRevision = assetSelection?.revision;\n`
    + `      }\n`);

assert.equal(sha256(source), candidateSha256, 'Generated candidate differs from the measured trial');
if (fs.existsSync(outputPath)) {
  assert.equal(sha256(fs.readFileSync(outputPath)), candidateSha256, 'Refusing to overwrite a different candidate file');
} else {
  fs.writeFileSync(outputPath, source, { flag: 'wx' });
}

console.log(JSON.stringify({ outputPath, sha256: candidateSha256, baseline: 'ca8692a' }, null, 2));

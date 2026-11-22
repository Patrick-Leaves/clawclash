'use strict';

// Local QA preloader. Freeze one trusted candidate for the browser runner,
// Node test reads, and the last temporary revision in replay parity.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { fileURLToPath } = require('node:url');

const root = path.resolve(__dirname, '../../..');
const presentation = path.join(root, 'games/wizard/public/presentation.js');
const browserRunner = path.resolve(__dirname, '../chrome-streamed-player.cjs');
const parityRunner = path.resolve(__dirname, '../replay-parity-diagnostic.cjs');
const candidatePath = process.env.WIZARD_QA_PRESENTATION;
assert.ok(candidatePath && path.isAbsolute(candidatePath), 'WIZARD_QA_PRESENTATION must name an absolute candidate path');
const candidateFile = fs.realpathSync(candidatePath);
assert.notEqual(candidateFile, fs.realpathSync(presentation), 'Use the separately generated candidate file');
assert.ok(fs.statSync(candidateFile).isFile(), 'Expected a regular candidate file');
const readFile = fs.readFileSync;
const candidate = readFile(candidateFile);
assert.ok(candidate.length > 0, 'Candidate source is empty');
const candidateLabel = 'historical-actor-' + createHash('sha256').update(candidate).digest('hex').slice(0, 12);

function replaceOnce(source, anchor, replacement) {
  assert.equal(source.split(anchor).length, 2, 'QA runner anchor changed: ' + anchor);
  return source.replace(anchor, replacement);
}

const loadCjs = Module._extensions['.cjs'] || Module._extensions['.js'];
Module._extensions['.cjs'] = function load(module, filename) {
  if (filename === browserRunner) {
    const freeze = 'const sources = readSources();';
    let source = readFile(filename, 'utf8');
    module.qaPresentation = candidate;
    module.qaLabel = candidateLabel;
    source = replaceOnce(source, freeze, `${freeze}\nsources.presentation = module.qaPresentation;`);
    source = replaceOnce(source, "revision: revision || 'working-tree-snapshot'", "revision: (revision || 'working-tree-snapshot') + '+' + module.qaLabel");
    return module._compile(source, filename);
  }
  if (filename === parityRunner) {
    const inspect = 'matrix.push(await inspect(resolvedDirectory, revision));';
    const source = replaceOnce(readFile(filename, 'utf8'), inspect, `
      const useCandidate = matrix.length === revisions.length - 1;
      if (useCandidate) module.applyQaPresentation(resolvedDirectory);
      matrix.push(await inspect(resolvedDirectory, useCandidate ? revision + '+' + module.qaLabel : revision));`);
    module.qaLabel = candidateLabel;
    module.applyQaPresentation = directory => {
      // The parity runner has already validated and populated this new temp directory.
      const file = path.join(directory, 'games/wizard/public/presentation.js');
      assert.ok(fs.lstatSync(file).isFile(), 'Expected presentation.js in the exported temporary tree');
      fs.writeFileSync(file, candidate, { flag: 'r+' });
      fs.truncateSync(file, candidate.length);
    };
    return module._compile(source, filename);
  }
  return loadCjs(module, filename);
};

// Only Node test processes (and command-line inspection) need the exact-file
// read overlay. Browser delivery is handled by the existing browser runner.
const entry = process.argv[1];
if (!entry || path.resolve(entry).startsWith(path.join(root, 'test') + path.sep)) {
  const isPresentation = file => {
    if (file instanceof URL && file.protocol === 'file:') file = fileURLToPath(file);
    return typeof file === 'string' && path.resolve(file) === presentation;
  };
  fs.readFileSync = function read(file, options) {
    if (!isPresentation(file)) return readFile.apply(this, arguments);
    const encoding = typeof options === 'string' ? options : options?.encoding;
    return encoding ? candidate.toString(encoding) : Buffer.from(candidate);
  };

  const loadJs = Module._extensions['.js'];
  Module._extensions['.js'] = function load(module, filename) {
    if (!isPresentation(filename)) return loadJs(module, filename);
    return module._compile(candidate.toString('utf8'), filename);
  };
}

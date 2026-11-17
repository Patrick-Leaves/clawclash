'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const root = path.join(__dirname, '..');
const builderFile = path.join(root, 'tools/wizard-art/build-handpainted-motion.js');
const oldDirectory = 'QA/巫师对决手绘动态样例_2026-11-14';
const fullDirectory = 'QA/巫师对决全量手绘扩展_2026-11-15';

test('full build isolates reports/contact sheets from accepted sample evidence and supports an explicit output directory', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'wizard-painted-build-output-'));
  const oldReport = path.join(root, oldDirectory, 'handpainted-motion-build.json');
  const before = fs.readFileSync(oldReport);
  const escapedWrites = [];
  // Run the actual builder and write real files. Redirect any legacy destination
  // to the temporary tree before it can touch accepted evidence or runtime art.
  function safeDestination(filename) {
    const absolute = path.resolve(filename);
    if (absolute.startsWith(temporary + path.sep)) return absolute;
    escapedWrites.push(absolute);
    const mapped = path.join(temporary, 'unsafe-destinations', path.relative(root, absolute));
    fs.mkdirSync(path.dirname(mapped), { recursive: true });
    return mapped;
  }
  const safeFs = { ...fs,
    mkdirSync(directory, options) { return fs.mkdirSync(safeDestination(directory), options); },
    writeFileSync(filename, ...args) { return fs.writeFileSync(safeDestination(filename), ...args); },
  };
  const localRequire = createRequire(builderFile);
  const module = { exports: {} };
  const sandbox = { module, exports: module.exports, __dirname: path.dirname(builderFile),
    require(id) { return id === 'node:fs' ? safeFs : localRequire(id); }, Buffer, console, process };
  vm.runInNewContext(fs.readFileSync(builderFile, 'utf8'), sandbox, { filename: builderFile });
  try {
    module.exports.build({ outputRoot: temporary });
    assert.deepEqual(escapedWrites, [], 'build must honor isolated outputRoot before writing any artifact');
    const defaultDirectory = path.join(temporary, fullDirectory);
    assert.ok(fs.existsSync(path.join(defaultDirectory, 'handpainted-motion-build.json')));
    assert.ok(fs.existsSync(path.join(defaultDirectory, 'wizard-motion-contact.png')));
    assert.equal(fs.existsSync(path.join(temporary, oldDirectory)), false);
    assert.deepEqual(fs.readFileSync(oldReport), before, 'accepted sample report stays byte-identical');

    const explicitDirectory = path.join(temporary, 'explicit-qa');
    module.exports.build({ outputRoot: temporary, outputDirectory: explicitDirectory });
    assert.deepEqual(escapedWrites, []);
    assert.ok(fs.existsSync(path.join(explicitDirectory, 'handpainted-motion-build.json')));
    assert.ok(fs.existsSync(path.join(explicitDirectory, 'wizard-motion-contact.png')));
    assert.deepEqual(fs.readFileSync(oldReport), before);
  } finally {
    // The sole removal target is this test's verified OS temporary directory.
    assert.ok(temporary.startsWith(path.join(os.tmpdir(), 'wizard-painted-build-output-')));
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

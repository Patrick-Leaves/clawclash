'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { compileFrameDictionary } = require('./frame-dictionary');
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const jsonBytes = value => Buffer.from(`${JSON.stringify(value)}\n`);

async function checkDirectory(directory) {
  // Walk through existing parents so an unknown symlink cannot redirect output.
  const parsed = path.parse(directory), parts = directory.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Unsafe output directory: ${current}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
async function verifyExisting(file, bytes) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || !(await fs.readFile(file)).equals(bytes)) throw new Error(`Output conflict / 已存在内容不符: ${file}`);
    return true;
  } catch (error) { if (error.code !== 'ENOENT') throw error; return false; }
}
async function createOrVerify(file, bytes) {
  await checkDirectory(path.dirname(file));
  await fs.mkdir(path.dirname(file), { recursive: true });
  if (await verifyExisting(file, bytes)) return;
  try { await fs.writeFile(file, bytes, { flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; await verifyExisting(file, bytes); }
}

/**
 * groups: [{ id: safe-flat-name, manifest: schema1, readPage: async page => PNG Buffer }].
 * Returns index/report only; all PNGs and group JSONs go beneath a deterministic
 * new v1-<sha256> directory within the required outputRoot. Source reads are
 * injected, so this builder never guesses a source path or edits a source file.
 */
async function compileCatalog({ outputRoot, groups, rootUrl = '/games/wizard/frame-dictionary' } = {}) {
  if (typeof outputRoot !== 'string' || outputRoot.length === 0 || !Array.isArray(groups) || groups.length === 0
    || typeof rootUrl !== 'string' || /[?#\\]/.test(rootUrl)) throw new Error('Explicit outputRoot, groups and valid rootUrl required');
  const ids = new Set();
  for (const group of groups) {
    if (!group || typeof group.id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(group.id) || ids.has(group.id)
      || typeof group.readPage !== 'function') throw new Error('Invalid/duplicate catalog group');
    ids.add(group.id);
  }
  const root = path.resolve(outputRoot); await checkDirectory(root);
  const files = new Map(), compiled = [];
  for (const group of groups) {
    const result = await compileFrameDictionary(group.manifest, { readPage: group.readPage, rootUrl: '',
      writeFile: async (name, bytes) => {
        if (files.has(name) && !files.get(name).equals(bytes)) throw new Error(`Dictionary content collision: ${name}`);
        files.set(name, bytes);
      } });
    compiled.push({ id: group.id, ...result });
  }
  const version = `v1-${sha256(jsonBytes({ rootUrl, groups: compiled.map(group => ({ id: group.id, manifest: group.manifest })) }))}`;
  const prefix = `${rootUrl.replace(/\/$/, '')}${rootUrl ? '/' : ''}${version}`;
  const index = { schemaVersion: 2, storage: 'frame-dictionary-v1', version, groups: [] };
  const report = { version, groupCount: groups.length, logicalFrames: 0, uniqueFrames: files.size,
    compressedBytes: 0, decodedBytes: 0, maxCompressedBytes: 0, maxDecodedBytes: 0, groups: [] };
  const pageMetadata = new Map();
  for (const group of compiled) {
    for (const page of group.manifest.pages) {
      page.url = `${prefix}/${page.url}`; pageMetadata.set(page.id, page);
    }
    const name = `groups/${group.id}.json`, bytes = jsonBytes(group.manifest);
    files.set(name, bytes);
    index.groups.push({ id: group.id, url: `${prefix}/${name}`, sha256: sha256(bytes), metadataBytes: bytes.length,
      logicalFrames: group.stats.logicalFrames, uniqueFrames: group.stats.uniqueFrames,
      compressedBytes: group.stats.compressedBytes, decodedBytes: group.stats.decodedBytes });
    report.logicalFrames += group.stats.logicalFrames;
    report.groups.push({ id: group.id, ...group.stats, metadataBytes: bytes.length });
  }
  for (const page of pageMetadata.values()) {
    report.compressedBytes += page.compressedBytes; report.decodedBytes += page.decodedBytes;
    report.maxCompressedBytes = Math.max(report.maxCompressedBytes, page.compressedBytes);
    report.maxDecodedBytes = Math.max(report.maxDecodedBytes, page.decodedBytes);
  }
  index.stats = { groupCount: report.groupCount, logicalFrames: report.logicalFrames, uniqueFrames: report.uniqueFrames,
    compressedBytes: report.compressedBytes, decodedBytes: report.decodedBytes };
  files.set('index.json', jsonBytes(index));
  files.set('index.js', Buffer.from(`'use strict';\n(function(r,v){if(typeof module==='object'&&module.exports)module.exports=v;else r.WizardFrameDictionaryIndex=v;})(typeof globalThis!=='undefined'?globalThis:this,${JSON.stringify(index)});\n`));
  files.set('report.json', jsonBytes(report));
  const destination = path.join(root, version);
  // Preflight every existing target before making any output mutations.
  for (const [name, bytes] of files) {
    const target = path.join(destination, name);
    await checkDirectory(path.dirname(target)); await verifyExisting(target, bytes);
  }
  for (const [name, bytes] of files) await createOrVerify(path.join(destination, name), bytes);
  return { index, report };
}

module.exports = { compileCatalog };

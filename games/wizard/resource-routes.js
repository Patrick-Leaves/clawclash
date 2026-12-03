'use strict';
// Main-process-only, exact generated whitelist. No URL is used as an arbitrary path.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const legacyStages = require('./legacy-resource-versions.json');

const FRAME_ID = /^f-\d+x\d+-[a-f0-9]{64}$/;
const MAX_BATCH_FRAMES = 16;
const MAX_BATCH_BYTES = 300 * 1024;

function readRegisteredFile(root, name, spec) {
 const target = path.resolve(root, name);
 if (!target.startsWith(root + path.sep)) throw Error('Invalid registered file path');
 const stat = fs.lstatSync(target);
 if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== spec.fileBytes || fs.realpathSync(target) !== target) {
  throw Error('Invalid registered file');
 }
 const bytes = fs.readFileSync(target);
 if (bytes.length !== spec.fileBytes || crypto.createHash('sha256').update(bytes).digest('hex') !== spec.sha256) {
  throw Error('Registered file integrity mismatch');
 }
 return bytes;
}

function sendFrameBatch(req, res, match, versions) {
 const denied = () => { res.writeHead(404, {'Cache-Control': 'no-store'}); res.end('Not Found'); };
 const bundle = versions.get(match[1]);
 const prefix = match[0] + '?frames=';
 if (!bundle || !req.url.startsWith(prefix) || req.url.includes('%')) return denied();
 const ids = req.url.slice(prefix.length).split(',');
 if (ids.length < 2 || ids.length > MAX_BATCH_FRAMES || new Set(ids).size !== ids.length) return denied();
 const files = [];
 let total = 0;
 for (const id of ids) {
  if (!FRAME_ID.test(id)) return denied();
  const name = 'frames/' + id + '.png';
  if (!Object.hasOwn(bundle.whitelist.files, name)) return denied();
  const spec = bundle.whitelist.files[name];
  if (!Number.isSafeInteger(spec.fileBytes) || spec.fileBytes < 1) return denied();
  total += spec.fileBytes;
  if (total > MAX_BATCH_BYTES) return denied();
  files.push({ name, spec });
 }
 try {
  const bytes = Buffer.concat(files.map(({ name, spec }) => readRegisteredFile(bundle.root, name, spec)), total);
  res.writeHead(200, {'Content-Type': 'application/octet-stream', 'Content-Length': total,
   'Cache-Control': 'private, max-age=300', 'X-Content-Type-Options': 'nosniff'});
  res.end(bytes);
 } catch { return denied(); }
}

// The pack itself is never registered as a public asset.
function sendStage(req, res, match, versions) {
 const denied = () => { res.writeHead(404, {'Cache-Control': 'no-store'}); res.end('Not Found'); };
 const stages = versions.get(match[1])?.stages;
 if (!stages || req.url.split('?')[0].includes('%')) return denied();
 try {
  if (!Object.hasOwn(stages.groups, match[2])) return denied();
  const group = stages.groups[match[2]];
  if (!Object.hasOwn(group.stages, match[3])) return denied();
  const spec = group.stages[match[3]];
  if (spec.url !== match[0] || !Number.isSafeInteger(spec.offset) || spec.offset < 0 ||
      !Number.isSafeInteger(spec.fileBytes) || spec.fileBytes < 1 || spec.fileBytes * 3 + 65536 > 2097152) return denied();
  const target = path.resolve(__dirname, 'public/resources', stages.pack);
  if (!fs.lstatSync(target).isFile() || fs.realpathSync(target) !== target) return denied();
  const fd = fs.openSync(target, 'r');
  let bytes;
  try {
   if (spec.offset + spec.fileBytes > fs.fstatSync(fd).size) return denied();
   bytes = Buffer.alloc(spec.fileBytes);
   let used = 0;
   while (used < bytes.length) {
    const n = fs.readSync(fd, bytes, used, bytes.length - used, spec.offset + used);
    if (!n) return denied();
    used += n;
   }
  } finally {
   fs.closeSync(fd);
  }
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== spec.sha256) return denied();
  res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8', 'Content-Length': bytes.length,
   'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'});
  res.end(bytes);
 } catch { return denied(); }
}
function mountResourceRoutes(route){
 const versions = new Map();
 const registered = [{resources: require('./public/resource-index'), stages: require('./public/stage-index')},
  require('./public/handpainted-samples-index'), require('./public/handpainted-expansion-index'),
  require('./public/handpainted-completion-spells-index'), require('./public/handpainted-completion-guardians-index'),
  require('./public/handpainted-completion-presets-index')];
 function register({resources, stages}) {
  const {version} = resources;
  if (!/^runtime-v1-[a-f0-9]{64}$/.test(version) || versions.has(version) || stages.version !== version ||
      !/^stages-v1-[a-f0-9]{64}\.pack$/.test(stages.pack)) throw Error('Invalid registered resource version');
  const root = path.resolve(__dirname, 'public/resources', version);
  const whitelist = JSON.parse(fs.readFileSync(path.join(root, 'http-whitelist.json'), 'utf8'));
  if (whitelist.version !== version || fs.realpathSync(root) !== root) throw Error('Invalid registered resource version root');
  const groups = Object.keys(resources.groups);
  const paintedPngCache = groups.length > 0 && groups.every(group => group.startsWith('handpainted-')) &&
    Object.keys(resources.staticImages).length === 0;
  const hall = new Set((resources.hallTiles || []).map((url, order) => {
   const spec = resources.staticImages[url];
   const name = 'hall/hall-' + order + '-' + spec?.sha256 + '.webp';
   if (order > 3 || !/^[a-f0-9]{64}$/.test(spec?.sha256) || spec.format !== 'webp' ||
       spec.size[0] !== 640 || spec.size[1] !== 360 ||
       url !== '/games/wizard/resources/' + version + '/' + name ||
       whitelist.files[name]?.sha256 !== spec.sha256 || whitelist.files[name]?.fileBytes !== spec.fileBytes) {
    throw Error('Invalid registered hall tile: ' + url);
   }
   return name;
  }));
  if (resources.hallTiles && hall.size !== 4) throw Error('Incomplete registered hall');
  versions.set(version, {root, whitelist, stages, paintedPngCache, hall});
 }
 for (const bundle of registered) register(bundle);
 // Keep the previous production version usable for already-open pages. Files
 // present in the checkout but absent from the registrations stay unpublished.
 for (const stages of legacyStages) {
  if (versions.has(stages.version)) continue;
  if (!/^runtime-v1-[a-f0-9]{64}$/.test(stages.version)) throw Error('Invalid legacy resource version');
  const resources = require('./public/resources/' + stages.version + '/index.json');
  if (resources.version !== stages.version) throw Error('Legacy resource index differs from registration');
  register({resources, stages});
 }
 route('GET', /^\/games\/wizard\/resources\/([a-z0-9-]+)\/stages\/([a-z0-9_-]+)\/([a-z0-9_-]+)\.json$/,
  (req, res, match) => sendStage(req, res, match, versions));
 route('GET', /^\/games\/wizard\/resources\/([^/]+)\/frames-batch$/,
  (req, res, match) => sendFrameBatch(req, res, match, versions));
 route('GET',/^\/games\/wizard\/resources\/([a-z0-9-]+)\/((?:groups\/[a-z0-9_-]+\.json)|(?:frames\/f-\d+x\d+-[a-f0-9]{64}\.png)|(?:hall\/hall-[0-3]-[a-f0-9]{64}\.webp))$/,(req,res,m)=>{
  const denied=()=>{res.writeHead(404,{'Cache-Control':'no-store'});res.end('Not Found');};
  const bundle = versions.get(m[1]);
  const webp = m[2].endsWith('.webp');
  if(!bundle||!Object.hasOwn(bundle.whitelist.files,m[2])||(webp&&!bundle.hall.has(m[2]))||req.url.split('?')[0].includes('%'))return denied();
  try{
   const bytes=readRegisteredFile(bundle.root,m[2],bundle.whitelist.files[m[2]]);
   const manifest = m[2].endsWith('.json');
   const cacheControl = !manifest && (webp || bundle.paintedPngCache) ? 'private, max-age=300' : 'no-store';
   const contentType = manifest ? 'application/json; charset=utf-8' : webp ? 'image/webp' : 'image/png';
   res.writeHead(200,{'Content-Type':contentType,'Content-Length':bytes.length,'Cache-Control':cacheControl,'X-Content-Type-Options':'nosniff'});res.end(bytes);
  }catch{return denied();}
 });
}
module.exports={mountResourceRoutes};

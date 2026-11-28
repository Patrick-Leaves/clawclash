'use strict';
// Main-process-only, exact generated whitelist. No URL is used as an arbitrary path.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');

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
 for (const {resources, stages} of registered) {
  const {version} = resources;
  if (!/^runtime-v1-[a-f0-9]{64}$/.test(version) || versions.has(version) || stages.version !== version ||
      !/^stages-v1-[a-f0-9]{64}\.pack$/.test(stages.pack)) throw Error('Invalid registered resource version');
  const root = path.resolve(__dirname, 'public/resources', version);
  const whitelist = JSON.parse(fs.readFileSync(path.join(root, 'http-whitelist.json'), 'utf8'));
  if (whitelist.version !== version || fs.realpathSync(root) !== root) throw Error('Invalid registered resource version root');
  const groups = Object.keys(resources.groups);
  const paintedPngCache = groups.length > 0 && groups.every(group => group.startsWith('handpainted-')) &&
    Object.keys(resources.staticImages).length === 0;
  versions.set(version, {root, whitelist, stages, paintedPngCache});
 }
 route('GET', /^\/games\/wizard\/resources\/([a-z0-9-]+)\/stages\/([a-z0-9_-]+)\/([a-z0-9_-]+)\.json$/,
  (req, res, match) => sendStage(req, res, match, versions));
 route('GET',/^\/games\/wizard\/resources\/([a-z0-9-]+)\/((?:groups\/[a-z0-9_-]+\.json)|(?:frames\/f-\d+x\d+-[a-f0-9]{64}\.png))$/,(req,res,m)=>{
  const denied=()=>{res.writeHead(404,{'Cache-Control':'no-store'});res.end('Not Found');};
  const bundle = versions.get(m[1]);
  if(!bundle||!Object.hasOwn(bundle.whitelist.files,m[2])||req.url.split('?')[0].includes('%'))return denied();
  const spec=bundle.whitelist.files[m[2]],target=path.resolve(bundle.root,m[2]);
  if(!target.startsWith(bundle.root+path.sep))return denied();
  try{
   const stat=fs.lstatSync(target);if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(target)!==target)return denied();
   const bytes=fs.readFileSync(target);if(bytes.length!==spec.fileBytes||crypto.createHash('sha256').update(bytes).digest('hex')!==spec.sha256)return denied();
   const manifest = m[2].endsWith('.json');
   const cacheControl = !manifest && bundle.paintedPngCache ? 'private, max-age=300' : 'no-store';
   res.writeHead(200,{'Content-Type':manifest?'application/json; charset=utf-8':'image/png','Content-Length':bytes.length,'Cache-Control':cacheControl,'X-Content-Type-Options':'nosniff'});res.end(bytes);
  }catch{return denied();}
 });
}
module.exports={mountResourceRoutes};

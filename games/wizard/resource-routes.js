'use strict';
// Main-process-only, exact generated whitelist. No URL is used as an arbitrary path.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function mountResourceRoutes(route){
 const index=require('./public/resource-index'),versionRoot=path.resolve(__dirname,'public/resources',index.version);
 const whitelist=JSON.parse(fs.readFileSync(path.join(versionRoot,'http-whitelist.json'),'utf8'));
 if(whitelist.version!==index.version||fs.realpathSync(versionRoot)!==versionRoot)throw Error('Invalid registered resource version root');
 route('GET',/^\/games\/wizard\/resources\/([a-z0-9-]+)\/((?:groups\/[a-z0-9_-]+\.json)|(?:frames\/f-\d+x\d+-[a-f0-9]{64}\.png))$/,(req,res,m)=>{
  const denied=()=>{res.writeHead(404,{'Cache-Control':'no-store'});res.end('Not Found');};
  if(m[1]!==index.version||!Object.hasOwn(whitelist.files,m[2])||req.url.split('?')[0].includes('%'))return denied();
  const spec=whitelist.files[m[2]],target=path.resolve(versionRoot,m[2]);
  if(!target.startsWith(versionRoot+path.sep))return denied();
  try{
   const stat=fs.lstatSync(target);if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(target)!==target)return denied();
   const bytes=fs.readFileSync(target);if(bytes.length!==spec.fileBytes||crypto.createHash('sha256').update(bytes).digest('hex')!==spec.sha256)return denied();
   res.writeHead(200,{'Content-Type':m[2].endsWith('.json')?'application/json; charset=utf-8':'image/png','Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(bytes);
  }catch{return denied();}
 });
}
module.exports={mountResourceRoutes};

'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {startApp}=require('./helpers/app');
test('registered wizard version/group/PNG work via actual HTTP with no-store and strict path whitelist',async t=>{
 const p=path.join(__dirname,'../games/wizard/public/resource-index.js');assert.ok(fs.existsSync(p),'resource index must exist');const index=require(p),s=await startApp(t);
 const group=Object.values(index.groups)[0],r=await fetch(s.base+group.url);assert.equal(r.status,200);assert.match(r.headers.get('content-type'),/application\/json/);assert.match(r.headers.get('cache-control'),/no-store/);
 const manifest=require('../games/wizard/public/resource-codec').decode(await r.json());const image=await fetch(s.base+manifest.pages[0].url);assert.equal(image.status,200);assert.match(image.headers.get('content-type'),/image\/png/);assert.match(image.headers.get('cache-control'),/no-store/);
 for(const url of [group.url.replace(index.version,'unknown'),group.url.replace(/[^/]+$/,'unknown.json'),group.url.replace('/groups/','/groups/extra/'),group.url.replace('/groups/','/%2e%2e/groups/'),group.url.replace('/groups/','/%252e%252e/groups/'),'/games/reversi/resources/'+index.version+'/index.json'])assert.equal((await fetch(s.base+url)).status,404,url);
 for(const url of ['/games/wizard/visual.js','/games/wizard/sprites/wizard-01.png'])assert.equal((await fetch(s.base+url)).status,200);
});
const http=require('node:http');
function rawGet(base,path){return new Promise((resolve,reject)=>{http.get(base+ '/', {path},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));}).on('error',reject);});}
test('raw HTTP rejects encoded paths/backslashes/traversal and unregistered otherwise valid files; POST never serves resources',async t=>{
 const index=require('../games/wizard/public/resource-index'),s=await startApp(t),prefix='/games/wizard/resources/'+index.version;
 for(const path of [prefix+'/groups/%2e%2e/index.json',prefix+'/groups/%252e%252e/index.json',prefix+'/groups%2fpixel-wizard-1.json',prefix+'/groups%5cpixel-wizard-1.json',prefix+'/groups/../index.json',prefix+'/index.json',prefix+'/build-report.json',prefix+'/frames/f-1x1-'+ '0'.repeat(64)+'.png',prefix+'/groups/pixel-wizard-1.json/extra'])assert.equal(await rawGet(s.base,path),404,path);
 assert.equal((await fetch(s.base+Object.values(index.groups)[0].url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,404);
});

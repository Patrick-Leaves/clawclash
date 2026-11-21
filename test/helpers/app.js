'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');const ROOT=path.resolve(__dirname,'../..');
async function startApp(t,{dbFile}={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'claw-retirement-'));const env={...process.env};
 for(const k of Object.keys(env))if(/^SMTP_|^(SESSION_SECRET|NODE_EXTRA_CA_CERTS|SSL_CERT_FILE|EMAIL_VERIFICATION)$/.test(k))delete env[k];
 Object.assign(env,{PORT:String(12000+Math.floor(Math.random()*20000)),DB_PATH:dbFile||path.join(dir,'test.db'),NODE_ENV:'test',SESSION_SECRET:'local-test-only'});
 const child=spawn(process.execPath,[path.join(ROOT,'server.js')],{cwd:ROOT,env,stdio:['ignore','pipe','pipe']});let logs='';
 child.stdout.on('data',b=>{logs+=b});child.stderr.on('data',b=>{logs+=b});
 const base='http://127.0.0.1:'+env.PORT;
 const stop=async()=>{if(child.exitCode===null&&child.signalCode===null){const exited=new Promise(r=>child.once('exit',r));child.kill();await exited;}};
 t.after(async()=>{await stop();fs.rmSync(dir,{recursive:true,force:true});});const deadline=Date.now()+20000;
 for(;;){try{if((await fetch(base+'/api/games')).ok)break;}catch{}if(child.exitCode!==null||Date.now()>deadline){await stop();throw Error('临时服务器启动失败：'+logs);}await new Promise(r=>setTimeout(r,50));}
 return{base,dir,dbFile:env.DB_PATH,pid:child.pid,stop};
}
module.exports={startApp};

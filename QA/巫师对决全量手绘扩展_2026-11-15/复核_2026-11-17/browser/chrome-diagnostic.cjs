'use strict';
// 仅诊断真实本机 Chrome 的接线、加载与交互；本报告不认可美术质量。
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../../..');
const { chromium } = require('C:/Users/Patri/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');
const { startApp } = require(path.join(root, 'test/helpers/app'));
const { makeShowcaseScenario, makeVisualReplay, captureReplay } = require(path.join(root, 'test/helpers/wizard-full-scenarios'));
const E = require(path.join(root, 'games/wizard/engine/engine'));
const Book = require(path.join(root, 'games/wizard/engine/spellbook'));
const spells = ['stun','disarm','tickle','frost','cleave','petrify','impede','silence','dispel','dance','shatter','shadowblade','hang','hellfire'];
const fixtures = new Map();
const after = [];
const tag = process.argv.find(arg => arg.startsWith('--tag='))?.slice(6) || '';
if (tag && !/^[a-z0-9-]+$/.test(tag)) throw Error('invalid output tag');
const outputName = name => tag ? tag + '-' + name : name;
const report = { status: 'diagnostic_only', artAcceptance: '未验收；64×64简化图形与静态阶段图的问题独立存在，本轮浏览器接线检查不能证明美术达标', startedAt: new Date().toISOString(), environment: { browser: '本机 Google Chrome', headless: true, isolation: 'startApp 独立临时数据库；仅账号/回放 API 使用真实引擎生成的隔离 fixture；实际 /g/wizard App、Render 与静态资源' }, cases: [], assertions: [], pageErrors: [], consoleErrors: [], requestFailures: [], resourceResponses: [], screenshots: [] };
let server, browser;
function check(label, value, extra) { report.assertions.push({ label, passed: !!value, extra }); }
for (const spell of spells) for (const leftSeat of ['a','b']) {
  const scenario = makeShowcaseScenario(spell, { leftSeat });
  const replay = makeVisualReplay(scenario.replay, { presetA: 1, presetB: 1, guardianA: 'deer', guardianB: 'deer' });
  if (E.replayFrom(replay).endHash !== replay.endHash) throw Error('fixture hash mismatch');
  fixtures.set(spell + '-' + leftSeat, { scenario, replay, captured: captureReplay(replay) });
}
async function install(context, page) {
  const summary = { id: 1, name: '诊断巫师甲', currentVersion: 1, status: 'published', rp: 100, wins: 1, losses: 0, draws: 0, avatar: 'preset:1' };
  await context.route('**/api/**', async route => {
    const url = new URL(route.request().url()); let body;
    if (url.pathname === '/api/me') body = { ok:true, account:{id:1,nickname:'本机诊断'}, players:{wizard:summary} };
    else if (url.pathname === '/api/games/wizard/me') body = {ok:true,wizard:summary};
    else if (url.pathname.endsWith('/players/1/spells')) body = {ok:true,guardian:'deer',spells:fixtures.values().next().value.replay.spells.a.map(id => ({id,...E.publicBook(Book.book(2))[id]}))};
    else if (url.pathname.endsWith('/players/1/appearance')) body = {ok:true,kind:'preset',preset:1,guardian:'deer'};
    else if (url.pathname.endsWith('/me/versions')) body = {ok:true,versions:[]};
    else if (url.pathname.endsWith('/me/matches')) body = {ok:true,battles:[...fixtures.keys()].map(id=>({matchUrlId:id,opponentName:id,result:'win',reason:'time'}))};
    else if (url.pathname.startsWith('/api/games/wizard/match/')) {const f=fixtures.get(url.pathname.split('/').pop()); if(!f) throw Error('unknown fixture'); body={ok:true,replayAvailable:true,replay:f.replay,challengerName:'诊断巫师甲',challengedName:'诊断巫师乙'};}
    else return route.continue();
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  });
  page.on('pageerror',e=>report.pageErrors.push(e.message));
  page.on('console',m=>{if(m.type()==='error') report.consoleErrors.push(m.text());});
  page.on('requestfailed',r=>report.requestFailures.push({url:r.url(),error:r.failure()?.errorText}));
  page.on('response',r=>{if(r.url().includes('/games/wizard/') && /\.(png|json)(\?|$)/.test(r.url())) report.resourceResponses.push({url:r.url(),status:r.status()});});
  await page.goto(server.base+'/g/wizard',{waitUntil:'networkidle'});
  await page.evaluate(()=>{
    const qa=window.__diagnostic={created:0,player:null,latest:null,sampled:null,selections:[],draws:{},sourceRectSamples:{},sourceRectViolations:[],frameRectChecks:0,frameRectViolations:[],errors:[]};
    const presentation=window.WizardPresentation;
    window.WizardPresentation={...presentation,createTrack(...args){
      const track=presentation.createTrack(...args);
      return {...track,sample(...sampleArgs){const sampled=track.sample(...sampleArgs);qa.sampled=sampled;return sampled;}};
    }};
    const assets=window.WizardAssets;
    window.WizardAssets={...assets,async prepare(...args){const selected=await assets.prepare(...args);qa.selections.push(selected);return selected;}};
    const render=window.WizardRender;
    window.WizardRender={...render,createReplay(canvas,payload,hooks={}){
      qa.created++;qa.latest=null;qa.sampled=null;
      qa.player=render.createReplay(canvas,payload,{...hooks,onFrame(frame){qa.latest=frame;hooks.onFrame?.(frame);},onError(error){qa.errors.push(error.message);hooks.onError?.(error);}});
      return qa.player;
    }};
    const original=CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage=function(img,...args){if(img?.src?.includes('handpainted')){
      qa.draws[img.src]=(qa.draws[img.src]||0)+1;
      if(args.length===8){const rect=args.slice(0,4),key=img.src+'|'+rect.join(',');
        if(Object.keys(qa.sourceRectSamples).length<500)qa.sourceRectSamples[key]={src:img.src,rect,imageSize:[img.naturalWidth,img.naturalHeight]};
        if(rect[0]<0||rect[1]<0||rect[0]+rect[2]>img.naturalWidth||rect[1]+rect[3]>img.naturalHeight)if(qa.sourceRectViolations.length<100)qa.sourceRectViolations.push({src:img.src,rect,imageSize:[img.naturalWidth,img.naturalHeight]});
        if(/handpainted-spell-(stun|disarm|petrify|silence|hang)-full/.test(img.src)){
          const motions=(qa.sampled?.fx||[]).filter(fx=>fx.motion&&new URL(fx.motion.url,location.href).href===img.src).map(fx=>fx.motion);
          if(motions.length)qa.frameRectChecks++;
          if(motions.length&&!motions.some(m=>rect[0]>=m.rect[0]&&rect[1]>=m.rect[1]&&rect[0]+rect[2]<=m.rect[0]+m.rect[2]&&rect[1]+rect[3]<=m.rect[1]+m.rect[3])&&qa.frameRectViolations.length<100)qa.frameRectViolations.push({src:img.src,rect,expectedRects:motions.map(m=>m.rect)});
        }
      }
    }return original.call(this,img,...args);};
  });
}
async function open(page,id){
  const before=await page.evaluate(()=>window.__diagnostic.created);
  await page.locator('[data-navkey="wzmybot"]').click();
  await page.locator('#wzGoDetail').click();
  await page.locator('[data-wz-detail-tab="matches"]').click();
  await page.locator('#wzRpArtStyle').evaluate(s=>{s.value='handpainted';});
  await page.locator('[data-wz-replay="'+id+'"]').click();
  await page.waitForFunction(n=>window.__diagnostic.created>n&&window.__diagnostic.latest&&window.__diagnostic.player.status()!=='loading',before);
  await page.evaluate(async()=>{const qa=window.__diagnostic;await qa.player.ready;qa.player.pause();qa.player.setSpeed(1);qa.player.seekTime(0);qa.draws={};});
}
async function snap(page){return page.evaluate(()=>{
  const qa=window.__diagnostic,f=qa.latest,s=qa.selections.at(-1),c=document.querySelector('#wzReplayCanvas');
  return JSON.parse(JSON.stringify({sceneMs:f?.position?.sceneMs,mediaMs:f?.position?.mediaMs,tick:f?.tick,playing:f?.playing,status:qa.player.status(),display:f?.display,actors:f?.actors,draws:qa.draws,errors:qa.errors,selection:{artStyle:s?.artStyle,handpainted:s?.handpainted,imageCount:s?.images?.size,images:[...(s?.images||new Map())].map(([key,img])=>({key,complete:img.complete,width:img.naturalWidth,height:img.naturalHeight,src:img.src}))},canvas:{width:c.width,height:c.height,cssWidth:c.clientWidth,cssHeight:c.clientHeight},names:{left:document.querySelector('#wzRpMeName').textContent,right:document.querySelector('#wzRpOppName').textContent}}));
});}
async function run(){
  try{
    server=await startApp({after:fn=>after.push(fn)});report.environment.base=server.base;report.environment.temporaryDirectory=server.dir;
    browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});report.environment.version=browser.version();
    const context=await browser.newContext({viewport:{width:1440,height:1100},deviceScaleFactor:1});const page=await context.newPage();await install(context,page);
    for(const [id,f]of fixtures){
      console.log('DIAGNOSTIC '+id);await open(page,id);
      const start=await snap(page);const current={id,spell:f.scenario.spell,leftSeat:f.replay.leftSeat,fixture:{ticks:f.replay.ticks,endHash:f.replay.endHash,releaseTick:f.scenario.releaseTick,contactTick:f.scenario.contactTick},initial:start,checkpoints:[]};
      check(id+' 手绘资源全部可用',start.selection.images.length>0&&start.selection.images.every(i=>i.complete&&i.width>0));
      check(id+' 左右姓名映射',start.names.left===(f.replay.leftSeat==='a'?'诊断巫师甲':'诊断巫师乙')&&start.names.right===(f.replay.leftSeat==='a'?'诊断巫师乙':'诊断巫师甲'),start.names);
      const times=[...new Set(f.scenario.checkpoints.map(p=>Math.max(0,p.tick*100+50)))];
      for(const ms of times){await page.evaluate(ms=>window.__diagnostic.player.seekTime(ms),ms);const state=await snap(page);current.checkpoints.push({requestedSceneMs:ms,...state});}
      const semanticEvents=f.captured.events.filter(e=>e.spell===f.scenario.spell&&e.actorSeat==='a'&&['release','hit','burn','blocked','statusChanged','entityEnd'].includes(e.type));
      const distinctEvents=[...new Map(semanticEvents.map(e=>[e.type,e])).values()].slice(0,6);
      current.eventAnchors=[];
      for(const event of distinctEvents){
        await page.evaluate(eventId=>{const p=window.__diagnostic.player;p.seekEvent(eventId);p.seekMedia(p.mediaTime()+20);},event.eventId);
        const state=await snap(page);current.checkpoints.push({requestedEventId:event.eventId,eventType:event.type,...state});
        current.eventAnchors.push({eventId:event.eventId,type:event.type,sceneMs:state.sceneMs,mediaMs:state.mediaMs});
      }
      check(id+' 实际drawImage绘制手绘图片',current.checkpoints.some(p=>Object.keys(p.draws).length>0));
      const skillDraws=Object.keys(current.checkpoints.at(-1).draws).filter(url=>url.includes(f.scenario.spell));current.skillDraws=skillDraws;
      check(id+' 实际绘制对应技能图集',skillDraws.length>0,skillDraws);
      await page.evaluate(()=>{const p=window.__diagnostic.player;p.seekTime(1200);p.pause();});
      const pauseBefore=await snap(page);await page.waitForTimeout(160);const pauseAfter=await snap(page);
      check(id+' 暂停保持位置',pauseBefore.sceneMs===pauseAfter.sceneMs&&!pauseAfter.playing);
      await page.locator('#wzRpStep').click();const step=await snap(page);check(id+' 界面逐帧推进',step.mediaMs>pauseAfter.mediaMs&&!step.playing,{before:pauseAfter.mediaMs,after:step.mediaMs});
      const marker=page.locator('#wzRpMarks [data-wz-event]').first();current.eventMarkerCount=await page.locator('#wzRpMarks [data-wz-event]').count();
      if(current.eventMarkerCount){const attr=await marker.getAttribute('data-wz-event');await marker.click({force:true});const event=await snap(page);current.eventJump={eventId:attr,...event};check(id+' 界面事件跳转',!event.playing&&event.mediaMs!==step.mediaMs,current.eventJump.sceneMs);}else check(id+' 界面事件跳转',false,'没有事件标记');
      await page.evaluate(()=>window.__diagnostic.player.seekTime(1000));await page.locator('#wzRpPlay').click();await page.waitForTimeout(200);await page.locator('#wzRpPlay').click();const native=await snap(page);check(id+' 原生播放时钟前进并可暂停',native.sceneMs>1000&&!native.playing,{sceneMs:native.sceneMs});
      if(['stun-a','stun-b','cleave-a','impede-a','dispel-b','hellfire-a','hang-b'].includes(id)){
        const event=semanticEvents.find(e=>['hit','burn','blocked'].includes(e.type))||semanticEvents.find(e=>e.type==='release');
        if(!event)throw Error('Missing semantic screenshot event for '+id);
        await page.evaluate(eventId=>{const p=window.__diagnostic.player;p.seekEvent(eventId);p.seekMedia(p.mediaTime()+20);},event.eventId);
        const at=await snap(page);const name=outputName(id+'-contact.png');await page.locator('#wzReplayCanvas').screenshot({path:path.join(__dirname,name)});report.screenshots.push({id,file:name,sceneMs:at.sceneMs,mediaMs:at.mediaMs,eventId:event.eventId,eventType:event.type,note:'实际事件媒体锚点后20ms；仅诊断取样，未通过美术验收'});
      }
      report.cases.push(current);
    }
    const final=await snap(page);report.playerErrors=final.errors;
    report.sourceRectDiagnostics=await page.evaluate(()=>({samples:Object.values(window.__diagnostic.sourceRectSamples),violations:window.__diagnostic.sourceRectViolations,frameRectChecks:window.__diagnostic.frameRectChecks,frameRectViolations:window.__diagnostic.frameRectViolations}));
    check('控制台无错误',report.consoleErrors.length===0);check('实际观察到手绘束线逐帧矩形取样',report.sourceRectDiagnostics.frameRectChecks>0);check('已观察的束线未超出当前帧矩形',report.sourceRectDiagnostics.frameRectViolations.length===0);check('已观察的图片取样未超出页',report.sourceRectDiagnostics.violations.length===0);
    check('所有页面无未捕获异常',report.pageErrors.length===0);check('播放器无内部错误',report.playerErrors.length===0);check('没有资源请求失败',report.requestFailures.length===0);check('图片与清单请求全部成功',report.resourceResponses.every(r=>r.status===200||r.status===304));
    report.finishedAt=new Date().toISOString();report.diagnosticRunCompleted=true;
  }catch(error){report.fatalError={message:error.message,stack:error.stack};process.exitCode=1;}
  finally{
    if(browser)await browser.close().catch(e=>{report.cleanupBrowserError=e.message;});
    for(const cleanup of after.reverse())await cleanup().catch(e=>{report.cleanupError=e.message;});
    report.cleanup={browserClosed:!!browser,temporaryDirectoryRemoved:server?!fs.existsSync(server.dir):null};
    report.counts={cases:report.cases.length,assertions:report.assertions.length,passed:report.assertions.filter(a=>a.passed).length,failed:report.assertions.filter(a=>!a.passed).length,pageErrors:report.pageErrors.length,requestFailures:report.requestFailures.length,screenshots:report.screenshots.length};
    if(report.counts.failed)process.exitCode=1;
    compactReport(report);
    fs.writeFileSync(path.join(__dirname,outputName('chrome-diagnostic.json')),JSON.stringify(report,null,2));console.log(JSON.stringify({status:report.status,counts:report.counts,fatalError:report.fatalError,cleanup:report.cleanup}));
  }
}
function compactReport(value){
  const compactActor=a=>({seat:a.seat,pos:a.pos,screen:a.screen,hp:a.hp,visualHp:a.visualHp,status:a.status,casting:a.casting,action:a.action,motion:a.motion?{id:a.motion.id,rect:a.motion.rect,url:a.motion.url}:null});
  const compactFrame=(frame,keepImages=false)=>{if(!frame)return; if(frame.actors)frame.actors=Object.fromEntries(Object.entries(frame.actors).map(([k,a])=>[k,compactActor(a)]));if(!keepImages&&frame.selection)delete frame.selection.images;};
  for(const c of value.cases){compactFrame(c.initial,true);for(const p of c.checkpoints)compactFrame(p);compactFrame(c.eventJump);}
}
if(require.main===module)run();
module.exports={compactReport};

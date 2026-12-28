// Mobile landscape QA: touch tap Play + touch drag ribbon, no cheat hooks.
import {spawn} from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const chrome=path.join(os.homedir(),'.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell');
const port=9335, url=process.env.QA_URL||'http://localhost:8791/';
const proc=spawn(chrome,['--headless','--disable-gpu','--no-sandbox',
  `--remote-debugging-port=${port}`,'--window-size=844,390','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function getWs(){
  for(let i=0;i<40;i++){try{
    const r=await fetch(`http://127.0.0.1:${port}/json/new?${url}`,{method:'PUT'});
    const j=await r.json(); if(j.webSocketDebuggerUrl)return j.webSocketDebuggerUrl;
  }catch(e){} await sleep(250);}
  throw new Error('no CDP target');
}
const ws=new WebSocket(await getWs());
await new Promise(r=>ws.addEventListener('open',r,{once:true}));
let id=0;const pending=new Map();const errors=[];
ws.addEventListener('message',ev=>{
  const m=JSON.parse(ev.data);
  if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}
  if(m.method==='Runtime.exceptionThrown')
    errors.push('EXCEPTION: '+(m.params.exceptionDetails.exception?.description||''));
});
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);
  ws.send(JSON.stringify({id:i,method,params}));});
const evl=async expr=>(await send('Runtime.evaluate',{expression:expr,returnByValue:true})).result?.result?.value;
await send('Runtime.enable');await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride',{width:844,height:390,deviceScaleFactor:2,mobile:true});
await send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
await sleep(2500);
const checks=[];const check=(n,ok)=>checks.push((ok?'PASS ':'FAIL ')+n);
const btn=await evl(`(()=>{const r=document.getElementById('btnPlay').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:btn.x,y:btn.y,id:1}]});
await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
await sleep(600);
check('HUD after touch Play', await evl(`!document.getElementById('hud').classList.contains('hidden')`));
const rect=await evl(`(()=>{const r=document.getElementById('game').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}})()`);
const gx=v=>rect.x+rect.w*v/1280, gy=v=>rect.y+rect.h*v/720;
await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:gx(300),y:gy(330),id:1}]});
for(let i=1;i<=20;i++){
  await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:gx(220+i*48),y:gy(330-Math.sin(i/4)*110),id:1}]});
  await sleep(15);
}
await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
await sleep(60);
const ink=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
console.log('ink % after touch ribbon:',ink);
check('touch ribbon spends ink', ink<100);
check('pulse button visible on mobile', await evl(`(()=>{const r=document.getElementById('btnPulse').getBoundingClientRect();return r.width>=60&&r.height>=40&&r.x>innerWidth*0.55})()`));
const bannerH=await evl(`document.getElementById('banner').getBoundingClientRect().height`);
const tutH=await evl(`document.getElementById('tutorial').getBoundingClientRect().height`);
console.log('banner/tutorial height px:',bannerH,tutH);
check('banner shrunk on phone landscape', bannerH>0&&bannerH<=66);
check('tutorial shrunk on phone landscape', tutH>0&&tutH<=58);
check('banner does not cover clock', await evl(`(()=>{const b=document.getElementById('banner').getBoundingClientRect();const t=document.querySelector('.pill.time').getBoundingClientRect();return b.bottom<=t.top||b.right<=t.left||b.left>=t.right})()`));
console.log('tutorial text:', await evl(`document.getElementById('tutorialText').textContent`));
console.log('pointer coarse:', await evl(`matchMedia('(pointer:coarse)').matches`));
check('tutorial does not mention WASD on touch', await evl(`!document.getElementById('tutorialText').textContent.includes('WASD')`));
check('menu keyboard text hidden on touch', await evl(`[...document.querySelectorAll('.kbd-only')].every(e=>getComputedStyle(e).display==='none')`));
const shot=await send('Page.captureScreenshot',{format:'png'});
// tap PULSE with touch after ink regen — must spend 50% via inputQueue
await sleep(2600);
const inkBefore=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
const pb=await evl(`(()=>{const r=document.getElementById('btnPulse').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:pb.x,y:pb.y,id:2}]});
await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
await sleep(250);
const inkAfter=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
console.log('ink % touch pulse:',inkBefore,'->',inkAfter);
check('touch pulse button spends ink', inkAfter<inkBefore-30);
// touch interrupted mid-stroke: browser fires pointercancel — the game
// must record a bare 'cancel', never an 'up' at (0,0)
await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:gx(400),y:gy(330),id:3}]});
for(let i=1;i<=6;i++){
  await send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:gx(400+i*40),y:gy(330-i*8),id:3}]});
  await sleep(15);
}
await send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});
await sleep(1300); // replay snapshot is saved every 60 ticks
const replay=await evl(`JSON.parse(localStorage.getItem('aurora-relay-last-replay')||'null')`);
check('replay version 2 recorded', !!replay&&replay.version===2);
check('pointercancel recorded as cancel, no up at (0,0)',
  !!replay&&replay.inputs.some(ev=>ev[1]==='cancel')&&
  !replay.inputs.some(ev=>ev[1]==='up'&&ev[2]===0&&ev[3]===0));
fs.writeFileSync(new URL('../screenshots/gd3a-fix-play-mobile-landscape.png',import.meta.url),
  Buffer.from(shot.result.data,'base64'));
console.log(checks.join('\n'));
console.log('console errors:',errors.length?errors:'none');
const ok=!checks.some(c=>c.startsWith('FAIL'))&&errors.length===0;
console.log(ok?'MOBILE QA PASS':'MOBILE QA FAIL');
ws.close();proc.kill();
process.exit(ok?0:1);

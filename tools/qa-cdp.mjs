// QA via CDP: real mouse/keyboard input only — no cheat hooks in the game.
import {spawn} from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const chrome=path.join(os.homedir(),'.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell');
const port=9334, url=process.env.QA_URL||'http://localhost:8791/';
const proc=spawn(chrome,['--headless','--disable-gpu','--no-sandbox',
  `--remote-debugging-port=${port}`,'--window-size=1280,800','about:blank'],{stdio:'ignore'});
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
  if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error')
    errors.push(m.params.args.map(a=>a.value||a.description||'').join(' '));
  if(m.method==='Runtime.exceptionThrown')
    errors.push('EXCEPTION: '+(m.params.exceptionDetails.exception?.description||''));
});
const send=(method,params={})=>new Promise(res=>{const i=++id;pending.set(i,res);
  ws.send(JSON.stringify({id:i,method,params}));});
const evl=async expr=>(await send('Runtime.evaluate',{expression:expr,returnByValue:true})).result?.result?.value;
await send('Runtime.enable');await send('Page.enable');
await sleep(2500);
const checks=[];const check=(n,ok)=>checks.push((ok?'PASS ':'FAIL ')+n);
check('no cheat hook', await evl(`typeof window.__aurora==='undefined'`));
check('menu visible', await evl(`!document.getElementById('menu').classList.contains('hidden')`));
check('daily button with UTC date', await evl(`document.getElementById('btnDaily').textContent.includes(new Date().toISOString().slice(0,10))`));
// click Play (real mouse)
const btn=await evl(`(()=>{const r=document.getElementById('btnDaily').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await send('Input.dispatchMouseEvent',{type:'mousePressed',x:btn.x,y:btn.y,button:'left',clickCount:1});
await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:btn.x,y:btn.y,button:'left',clickCount:1});
await sleep(600);
check('HUD visible after Play', await evl(`!document.getElementById('hud').classList.contains('hidden')`));
check('tutorial visible (first run)', await evl(`!document.getElementById('tutorial').classList.contains('hidden')`));
check('pulse button visible', await evl(`(()=>{const b=document.getElementById('btnPulse');const r=b.getBoundingClientRect();return r.width>0&&r.x>innerWidth*0.6&&r.y>innerHeight*0.7})()`));
check('ink bar visible', await evl(`document.getElementById('inkLabel').textContent.includes('AURORA INK')`));
check('daily banner visible', await evl(`document.getElementById('bannerTitle').textContent.includes('Daily Challenge')`));
// skip tutorial (real mouse)
const sk=await evl(`(()=>{const r=document.getElementById('btnSkipTutorial').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await send('Input.dispatchMouseEvent',{type:'mousePressed',x:sk.x,y:sk.y,button:'left',clickCount:1});
await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:sk.x,y:sk.y,button:'left',clickCount:1});
await sleep(300);
check('tutorial skipped', await evl(`document.getElementById('tutorial').classList.contains('hidden')`));
const t0=await evl(`+document.getElementById('time').textContent`);
// draw a ribbon across the sky (real drag)
const rect=await evl(`(()=>{const r=document.getElementById('game').getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}})()`);
const gx=v=>rect.x+rect.w*v/1280, gy=v=>rect.y+rect.h*v/720;
await send('Input.dispatchMouseEvent',{type:'mousePressed',x:gx(300),y:gy(330),button:'left',clickCount:1});
for(let i=1;i<=26;i++){
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:gx(240+i*40),y:gy(330-Math.sin(i/4.2)*120),button:'left'});
  await sleep(12);
}
await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:gx(1080),y:gy(330),button:'left',clickCount:1});
await sleep(150);
const inkAfterDraw=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
await sleep(2500);
const score=await evl(`+document.getElementById('score').textContent.replace(/,/g,'')`);
const t1=await evl(`+document.getElementById('time').textContent`);
check('time counts down ('+t0+'->'+t1+')', t1<t0);
console.log('ink % after ribbon:',inkAfterDraw);
check('drawing spends ink (<100%)', inkAfterDraw<100);
// wait for ink regen, then Space pulse must spend 50%
await sleep(2600);
const inkBeforePulse=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
await send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space'});
await send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space'});
await sleep(250);
const inkAfterPulse=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
console.log('ink % pulse:',inkBeforePulse,'->',inkAfterPulse);
check('space pulse spends ink', inkAfterPulse<inkBeforePulse-30);
// Pulse button (mouse here, same queue as touch) must also spend 50%
await sleep(2200);
const inkBeforeBtn=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
const pb=await evl(`(()=>{const r=document.getElementById('btnPulse').getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`);
await send('Input.dispatchMouseEvent',{type:'mousePressed',x:pb.x,y:pb.y,button:'left',clickCount:1});
await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:pb.x,y:pb.y,button:'left',clickCount:1});
await sleep(250);
const inkAfterBtn=await evl(`parseFloat(document.getElementById('inkFill').style.width)`);
console.log('ink % pulse button:',inkBeforeBtn,'->',inkAfterBtn);
check('pulse button spends ink', inkAfterBtn<inkBeforeBtn-30);
// draw a closed loop (real drag in a circle) — loop mechanic must not error
await send('Input.dispatchMouseEvent',{type:'mousePressed',x:gx(640+150),y:gy(330),button:'left',clickCount:1});
for(let i=1;i<=28;i++){
  const a=i/28*2*Math.PI;
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:gx(640+Math.cos(a)*150),y:gy(330+Math.sin(a)*150),button:'left'});
  await sleep(60);
}
await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:gx(790),y:gy(330),button:'left',clickCount:1});
await sleep(800);
console.log('score after ribbon flight:',score);
// keyboard steering + pause/resume
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA'});
await sleep(700);
await send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA'});
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'p',code:'KeyP'});
await sleep(300);
check('pause panel', await evl(`!document.getElementById('pausePanel').classList.contains('hidden')`));
await send('Input.dispatchKeyEvent',{type:'keyDown',key:'p',code:'KeyP'});
await sleep(300);
check('resume', await evl(`document.getElementById('pausePanel').classList.contains('hidden')`));
const shot=await send('Page.captureScreenshot',{format:'png'});
fs.writeFileSync(new URL('../screenshots/gd3a-fix-play-desktop.png',import.meta.url),
  Buffer.from(shot.result.data,'base64'));
const replayJson=await evl(`localStorage.getItem('aurora-relay-last-replay')`);
check('replay snapshot recorded', !!replayJson && JSON.parse(replayJson).mode==='daily' && JSON.parse(replayJson).inputs.length>10);
if(replayJson)fs.writeFileSync(new URL('../replay-qa.json',import.meta.url),replayJson);
console.log(checks.join('\n'));
console.log('console errors:',errors.length?errors:'none');
const ok=!checks.some(c=>c.startsWith('FAIL'))&&errors.length===0;
console.log(ok?'QA PASS':'QA FAIL');
ws.close();proc.kill();
process.exit(ok?0:1);

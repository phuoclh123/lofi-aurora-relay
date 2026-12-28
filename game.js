(() => {
'use strict';
/* Presentation layer only. All gameplay logic lives in sim.js (AuroraSim),
   shared verbatim with Node so a recorded replay re-simulates to the same
   score. Every gameplay input is queued, stamped with the tick it is
   applied on, and recorded into the replay. */
const S = window.AuroraSim, CONFIG = S.CONFIG, W = S.W, H = S.H;
const cv = document.getElementById('game'), ctx = cv.getContext('2d');
const $ = id => document.getElementById(id);
const img = {};
['bg','lofi','lofi-left','igloo','lantern','storm','orb'].forEach(n => {
  const i = new Image(); i.src = 'assets/' + n + '.svg'; img[n] = i;
});
const clamp = (v,a,b) => Math.max(a, Math.min(b, v));
const isTouch = () => !!(window.matchMedia && window.matchMedia('(pointer:coarse)').matches);
let decorRng = S.makeRng(2);
const drand = (a,b) => a + decorRng() * (b - a);   // snow / particles / shake only

// ---------- audio: tiny lofi synth, no files ----------
let AC = null, muted = false, master = null, padTimer = null;
function audio(){
  if (AC) { if (AC.state === 'suspended') AC.resume(); return; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    master = AC.createGain(); master.gain.value = muted ? 0 : 0.5; master.connect(AC.destination);
    const chords = [[220,261.6,329.6],[174.6,220,261.6],[196,246.9,293.7],[164.8,196,261.6]];
    let ci = 0;
    const pad = () => {
      if (!AC) return;
      chords[ci % chords.length].forEach(f => {
        const o = AC.createOscillator(), g = AC.createGain(), fl = AC.createBiquadFilter();
        o.type = 'triangle'; o.frequency.value = f; fl.type = 'lowpass'; fl.frequency.value = 900;
        g.gain.setValueAtTime(0, AC.currentTime);
        g.gain.linearRampToValueAtTime(0.035, AC.currentTime + 1.2);
        g.gain.linearRampToValueAtTime(0, AC.currentTime + 4.4);
        o.connect(fl); fl.connect(g); g.connect(master); o.start(); o.stop(AC.currentTime + 4.6);
      }); ci++;
    };
    pad(); padTimer = setInterval(pad, 4200);
  } catch (e) { /* audio optional */ }
}
function tone(f, dur = 0.18, type = 'sine', vol = 0.12, slide = 0){
  if (!AC || muted) return;
  const o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.setValueAtTime(f, AC.currentTime);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, f + slide), AC.currentTime + dur);
  g.gain.setValueAtTime(vol, AC.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, AC.currentTime + dur);
  o.connect(g); g.connect(master); o.start(); o.stop(AC.currentTime + dur + 0.02);
}
const sfx = {
  orb: c => { tone(660 + Math.min(c,10) * 60, 0.16, 'sine', 0.10); tone(990 + Math.min(c,10) * 60, 0.22, 'sine', 0.05); },
  pickup: () => { tone(523, 0.15); setTimeout(() => tone(784, 0.2), 90); },
  deliver: () => { [523,659,784,1046].forEach((f,i) => setTimeout(() => tone(f, 0.3, 'triangle', 0.11), i * 95)); },
  deliverMulti: n => { [523,659,784,1046,1318,1568].slice(0, 3 + n).forEach((f,i) => setTimeout(() => tone(f, 0.34, 'triangle', 0.12), i * 80)); },
  loop: () => { tone(392, 0.4, 'sine', 0.12, 420); setTimeout(() => tone(880, 0.35, 'triangle', 0.10), 110); },
  fever: () => { [659,880,1108,1318].forEach((f,i) => setTimeout(() => tone(f, 0.28, 'sawtooth', 0.055), i * 70)); },
  pulse: () => tone(220, 0.32, 'sine', 0.13, 520),
  hit: () => tone(160, 0.35, 'sawtooth', 0.10, -90),
  over: () => { [392,330,262].forEach((f,i) => setTimeout(() => tone(f, 0.4, 'triangle', 0.1), i * 180)); }
};

// ---------- state ----------
let state = 'menu'; // menu | playing | paused | over
let mode = 'free';  // free | daily
let sim = S.createSim(1);
let pendingInputs = [];   // [type, x, y] not yet stamped with a tick
let recordedInputs = [];  // [tick, type, x, y] — the replay
let replayMeta = { seed: 1, mode: 'free', date: null };
let shake = 0, trail = [], particles = [], floaters = [], snow = [];
let bannerUntil = -1, tutorialOn = false;
let best = +(localStorage.getItem(CONFIG.bestKey) || 0);
const TUTORIAL_KEY = 'aurora-relay-tutorial-v1';
const REPLAY_KEY = 'aurora-relay-last-replay';
const DAILY_BEST_KEY = 'aurora-relay-daily-best';

function queueInput(type, x = 0, y = 0){
  pendingInputs.push([type, Math.round(x), Math.round(y)]);
}
function currentReplay(){
  return {
    version: S.REPLAY_VERSION, seed: replayMeta.seed,
    mode: replayMeta.mode, date: replayMeta.date,
    ticks: sim.tickCount, score: sim.run.score,
    inputs: recordedInputs
  };
}
function saveReplaySnapshot(){
  try { localStorage.setItem(REPLAY_KEY, JSON.stringify(currentReplay())); } catch (e) {}
}
function dailyBest(){
  try {
    const d = JSON.parse(localStorage.getItem(DAILY_BEST_KEY) || 'null');
    return d && d.date === S.dailyDateStr(new Date()) ? d.score : 0;
  } catch (e) { return 0; }
}

function burst(x, y, color, n = 18, sp = 190){
  for (let i = 0; i < n; i++) { const a = drand(0, 6.28), v = drand(sp * 0.25, sp);
    particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40,
                     life: drand(.4, .95), t: 0, color, r: drand(2, 5) }); }
}
function floater(x, y, text, color = '#ffe2ae'){ floaters.push({ x, y, text, color, t: 0 }); }

function showBanner(title, sub, secs = 2.6){
  $('bannerTitle').textContent = title;
  $('bannerSub').textContent = sub || '';
  $('banner').classList.remove('hidden');
  bannerUntil = sim.elapsed + secs;
}
function hideBanner(){ $('banner').classList.add('hidden'); bannerUntil = -1; }
function syncHud(){
  const run = sim.run;
  $('score').textContent = run.score.toLocaleString('en-US');
  $('combo').textContent = '×' + run.combo;
  $('delivered').textContent = sim.delivered;
  $('time').textContent = Math.ceil(Math.max(0, run.timeLeft));
  $('time').parentElement.style.borderColor = run.timeLeft <= 10 ? 'rgba(255,120,140,.8)' : '';
  $('hearts').textContent = '♥'.repeat(Math.max(0, run.hearts)) + '♡'.repeat(Math.max(0, 3 - run.hearts));
  const inkPct = Math.round(100 * run.ink / CONFIG.inkMax);
  $('inkFill').style.width = inkPct + '%';
  $('inkWrap').classList.toggle('fever', run.fever > 0);
  $('inkLabel').textContent = run.fever > 0
    ? '🔥 FEVER ' + run.fever.toFixed(1) + 's — magnet + immunity'
    : 'AURORA INK ' + inkPct + '%' + (run.ink < CONFIG.pulseCost ? ' · pulse needs 50%'
      : (isTouch() ? ' · tap ⚡ PULSE' : ' · Space = pulse'));
  $('btnPulse').classList.toggle('ready', run.ink >= CONFIG.pulseCost);
  $('objective').innerHTML = run.carried > 0
    ? '🏮 ×' + run.carried + '/' + CONFIG.lanternMax + ' on board — ' +
      (run.carried < CONFIG.lanternMax ? 'grab more for a bigger payout, or deliver to the igloo!' : 'full train — deliver to the igloo!')
    : '✦ Collect orbs &nbsp;·&nbsp; 🏮 Carry up to 5 lanterns, deliver them together';
  if (bannerUntil >= 0 && sim.elapsed > bannerUntil) hideBanner();
  if (tutorialOn) {
    if (sim.elapsed >= 15) endTutorial();
    else $('tutorialText').textContent =
      sim.elapsed < 5 ? '1/3 · Drag to paint an aurora ribbon — Lofi glides along it.' +
        (isTouch() ? '' : ' WASD / arrows work too.') :
      sim.elapsed < 10 ? '2/3 · Pick up lanterns (up to 5). Delivering several at once pays far more — but each one slows you 3%.' :
      '3/3 · Draw a closed loop around a storm cloud to dissolve it (+300), or ' +
      (isTouch() ? 'tap ⚡ PULSE' : 'press Space') + ' for a pulse (50% ink).';
  }
}
function endTutorial(){
  tutorialOn = false;
  $('tutorial').classList.add('hidden');
  try { localStorage.setItem(TUTORIAL_KEY, '1'); } catch (e) {}
}

// ---------- input: queued, tick-stamped, recorded ----------
let drawing = false, lastPt = null;
function toGame(e){
  const r = cv.getBoundingClientRect();
  return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height };
}
cv.addEventListener('pointerdown', e => {
  audio();
  if (state !== 'playing') return;
  drawing = true; lastPt = toGame(e); queueInput('down', lastPt.x, lastPt.y);
  cv.setPointerCapture(e.pointerId);
});
cv.addEventListener('pointermove', e => {
  if (!drawing || state !== 'playing') return;
  const p = toGame(e);
  if (!lastPt || Math.hypot(p.x - lastPt.x, p.y - lastPt.y) > 14) {
    queueInput('move', p.x, p.y); lastPt = p;
  }
});
const endDraw = e => {
  if (drawing && e && e.clientX !== undefined && state === 'playing') {
    const p = toGame(e); queueInput('up', p.x, p.y);
  }
  drawing = false; lastPt = null;
};
cv.addEventListener('pointerup', endDraw);
// pointercancel carries no usable coordinates: queue a bare 'cancel'
// that only ends the stroke in the sim — never an 'up' at (0,0), which
// used to send Lofi flying to the top-left corner.
cv.addEventListener('pointercancel', () => {
  if (drawing && state === 'playing') queueInput('cancel');
  drawing = false; lastPt = null;
});

addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault();
  const ki = S.KEY_CODES.indexOf(k);
  if (ki >= 0 && state === 'playing' && !e.repeat) queueInput('key', ki, 1);
  if (e.key === ' ' && state === 'playing' && !e.repeat) queueInput('pulse');
  if (k === 'p') { if (state === 'playing') pause(); else if (state === 'paused') resume(); }
  if (k === 'm') toggleMute();
  if (e.key === 'Enter' && (state === 'menu' || state === 'over')) start(mode);
});
addEventListener('keyup', e => {
  const ki = S.KEY_CODES.indexOf(e.key.toLowerCase());
  if (ki >= 0 && (state === 'playing' || state === 'paused')) queueInput('key', ki, 0);
});
// Never leave a key stuck down. Pending (unrecorded) key inputs are
// dropped and a recorded 'blur' input clears held keys in the sim,
// so the replay reproduces the blur exactly.
addEventListener('blur', () => {
  drawing = false;
  pendingInputs = pendingInputs.filter(ev => ev[0] !== 'key');
  if (state === 'playing' || state === 'paused') queueInput('blur');
});

// ---------- flow ----------
function show(id){ ['menu','howto','pausePanel','over'].forEach(x => $(x).classList.toggle('hidden', x !== id)); }
function start(newMode){
  audio();
  mode = newMode === 'daily' ? 'daily' : 'free';
  const now = new Date();
  const seed = mode === 'daily' ? S.dailySeed(now) : (Date.now() >>> 0);
  replayMeta = { seed, mode, date: mode === 'daily' ? S.dailyDateStr(now) : null };
  sim = S.createSim(seed);
  decorRng = S.makeRng((seed ^ 0x9E3779B9) >>> 0);
  pendingInputs = []; recordedInputs = [];
  shake = 0; trail = []; particles = []; floaters = []; drawing = false;
  snow = Array.from({ length: 130 }, () => ({ x: drand(0, W), y: drand(0, H),
    r: drand(0.8, 2.6), s: drand(14, 46), p: drand(0, 6.28) }));
  state = 'playing'; show(null);
  $('hud').classList.remove('hidden');
  let seen = false;
  try { seen = !!localStorage.getItem(TUTORIAL_KEY); } catch (e) {}
  tutorialOn = !seen;
  $('tutorial').classList.toggle('hidden', seen);
  showBanner(mode === 'daily' ? '📅 Daily Challenge — ' + replayMeta.date : 'Act I — Calm skies',
             mode === 'daily' ? 'Same map for everyone today (UTC). Act I: collect orbs, start your lantern train'
                              : 'Collect orbs, start your lantern train', 2.6);
  syncHud();
}
function pause(){ if (state !== 'playing') return; state = 'paused'; show('pausePanel'); }
function resume(){ if (state !== 'paused') return; state = 'playing'; show(null); }
function toMenu(){ state = 'menu'; $('hud').classList.add('hidden'); show('menu'); updateBest(); }
function gameOver(){
  state = 'over'; sfx.over();
  if (tutorialOn) endTutorial();
  hideBanner();
  saveReplaySnapshot();
  const run = sim.run;
  const isBest = run.score > best;
  if (isBest) { best = run.score; localStorage.setItem(CONFIG.bestKey, best); }
  let dailyNote = '';
  if (mode === 'daily') {
    const db = dailyBest();
    if (run.score > db) {
      try { localStorage.setItem(DAILY_BEST_KEY,
        JSON.stringify({ date: replayMeta.date, score: run.score })); } catch (e) {}
      dailyNote = 'New daily best! ';
    } else dailyNote = 'Daily best: ' + db.toLocaleString('en-US') + '. ';
  }
  $('finalScore').textContent = run.score.toLocaleString('en-US');
  $('finalDelivered').textContent = sim.delivered;
  $('finalCombo').textContent = '×' + sim.bestCombo;
  $('finalRank').textContent = S.rank(run.score);
  $('overTitle').textContent = run.hearts <= 0 ? 'The storm got the lanterns' : 'The village glows tonight';
  $('overNote').textContent = (mode === 'daily' ? '📅 Daily Challenge ' + replayMeta.date + ' (UTC) — ' : '') +
    dailyNote + (isBest ? 'New personal best! ' : '') +
    (sim.delivered >= 4 ? 'Four or more lanterns home — the Flurry will remember this run.' :
     sim.delivered >= 1 ? 'Every lantern home is a window lit for someone. One more run?' :
     'Tip: grab a lantern early, then draw one long smooth ribbon to the igloo.');
  show('over');
}
function updateBest(){
  const db = dailyBest();
  $('bestLine').textContent =
    (best > 0 ? 'Personal best: ' + best.toLocaleString('en-US') + ' · ' + S.rank(best) : '') +
    (db > 0 ? (best > 0 ? '  ·  ' : '') + "Today's daily best: " + db.toLocaleString('en-US') : '');
  $('btnDaily').textContent = '📅 Daily Challenge — ' + S.dailyDateStr(new Date()) + ' (UTC)';
}
function toggleMute(){
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : 0.5;
  $('btnMute').textContent = muted ? '✕' : '♪';
}
$('btnPlay').onclick = () => start('free');
$('btnDaily').onclick = () => start('daily');
$('btnAgain').onclick = () => start(mode);
$('btnHow').onclick = () => { audio(); show('howto'); };
$('btnHowClose').onclick = () => show(state === 'menu' ? 'menu' : null);
$('btnPause').onclick = () => state === 'playing' ? pause() : resume();
$('btnMute').onclick = () => { audio(); toggleMute(); };
$('btnResume').onclick = resume;
$('btnRestart1').onclick = () => start(mode);
$('btnMenu1').onclick = toMenu;
$('btnMenu2').onclick = toMenu;
$('btnSkipTutorial').onclick = endTutorial;
$('btnPulse').addEventListener('pointerdown', e => {
  e.preventDefault(); audio();
  if (state === 'playing') queueInput('pulse');
});
$('btnShare').onclick = async () => {
  const text = `🏮 Lofi: Aurora Relay${mode === 'daily' ? ' 📅 Daily ' + replayMeta.date : ''} — ${sim.run.score.toLocaleString('en-US')} pts · ${sim.delivered} lanterns delivered · best combo ×${sim.bestCombo} · rank ${S.rank(sim.run.score)}\nDraw the aurora, deliver the light. #CLAYHackathon #Lofi #Sui`;
  try { await navigator.clipboard.writeText(text); $('btnShare').textContent = 'Copied ✓'; }
  catch (e) { $('btnShare').textContent = 'Copy failed'; }
  setTimeout(() => $('btnShare').textContent = 'Copy score card', 1800);
};
$('btnReplay').onclick = async () => {
  try { await navigator.clipboard.writeText(JSON.stringify(currentReplay()));
        $('btnReplay').textContent = 'Replay copied ✓'; }
  catch (e) { $('btnReplay').textContent = 'Copy failed'; }
  setTimeout(() => $('btnReplay').textContent = 'Copy replay', 1800);
};

// ---------- sim events -> presentation ----------
function handleEvents(events){
  const player = sim.player;
  for (const ev of events) {
    if (ev.type === 'orb') {
      floater(ev.x, ev.y - 34, '+' + ev.pts, '#5ff2d0');
      burst(ev.x, ev.y, '#5ff2d0', 16, 170);
      sfx.orb(ev.combo);
    } else if (ev.type === 'fever') {
      floater(player.x, player.y - 96, '🔥 AURORA FEVER!', '#ffb46b');
      burst(player.x, player.y, '#ffb46b', 40, 300);
      shake = Math.max(shake, 6); sfx.fever();
    } else if (ev.type === 'pickup') {
      burst(ev.x, ev.y, '#ffc46b', 22, 200);
      floater(ev.x, ev.y - 46, 'Lantern ×' + ev.carried + '/' + CONFIG.lanternMax, '#ffc46b');
      sfx.pickup();
    } else if (ev.type === 'deliver') {
      burst(sim.igloo.x, sim.igloo.y - 60, '#ffc46b', 30 + 14 * ev.n, 260 + 30 * ev.n);
      floater(sim.igloo.x - 40, sim.igloo.y - 150,
        'Delivered ×' + ev.n + ' +' + ev.pts.toLocaleString('en-US') +
        (ev.bonus > 0 ? ' · +' + ev.bonus + 's' : ''), '#ffe2ae');
      if (ev.n > 1) { shake = Math.max(shake, 4 + ev.n); sfx.deliverMulti(ev.n); }
      else sfx.deliver();
    } else if (ev.type === 'loop') {
      burst(ev.x, ev.y, '#b79cff', 30, 250);
      floater(ev.x, ev.y - 30, 'Loop! +' + (CONFIG.loopPoints * ev.cleared), '#b79cff');
      shake = Math.max(shake, 5); sfx.loop();
    } else if (ev.type === 'pulse') {
      burst(player.x, player.y, '#7cc7ff', 36, 320);
      floater(player.x, player.y - 80, ev.cleared ? 'Pulse! Storm cleared' : 'Pulse!', '#7cc7ff');
      shake = Math.max(shake, 6); sfx.pulse();
    } else if (ev.type === 'pulseFail') {
      floater(player.x, player.y - 80, 'Need 50% ink', '#9fd8f2');
    } else if (ev.type === 'inkFail') {
      floater(player.x, player.y - 80, 'Need ink to draw', '#9fd8f2');
    } else if (ev.type === 'feverShield') {
      burst(ev.x, ev.y, '#ffb46b', 30, 260);
      floater(ev.x, ev.y - 60, 'Fever shield!', '#ffb46b');
      sfx.loop();
    } else if (ev.type === 'stormHit') {
      shake = 11; sfx.hit();
      burst(player.x, player.y, '#b79cff', 26, 240);
      floater(player.x, player.y - 70,
        ev.drop > 0 ? 'Storm hit! Dropped ×' + ev.drop : 'Storm hit!', '#ff9db4');
    } else if (ev.type === 'act') {
      if (ev.idx === 1) showBanner('Act II — Crosswinds!', 'Wind pushes Lofi sideways — it flips every 6s');
      if (ev.idx === 2) showBanner('Act III — Storm surge!', 'Bigger, faster storm clouds');
    } else if (ev.type === 'warn') {
      if (ev.kind === 'crosswinds') showBanner('Crosswinds in 2s', 'Act II is coming', 2);
      else showBanner('Storm surge in 2s', 'Act III is coming', 2);
    }
  }
}

// ---------- fixed-step loop ----------
function presentationTick(dt){
  snow.forEach(s => { s.y += s.s * dt; s.x += Math.sin(sim.elapsed + s.p) * 12 * dt;
    if (s.y > H + 4) { s.y = -4; s.x = drand(0, W); } });
  shake = Math.max(0, shake - dt * 26);
  particles.forEach(p => { p.t += dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 120 * dt; });
  particles = particles.filter(p => p.t < p.life);
  floaters.forEach(f => { f.t += dt; f.y -= 44 * dt; });
  floaters = floaters.filter(f => f.t < 1.25);
  if (state === 'playing' &&
      Math.hypot(sim.player.vx, sim.player.vy) > 90 && decorRng() < 0.75)
    particles.push({ x: sim.player.x - sim.player.face * 44,
      y: sim.player.y + drand(-8, 22), vx: drand(-30, 10), vy: drand(-14, 26),
      life: drand(.35, .7), t: 0,
      color: decorRng() < 0.5 ? '#5ff2d0' : '#b79cff', r: drand(1.6, 3.6) });
}
function fixedUpdate(){
  presentationTick(CONFIG.step);
  if (state !== 'playing') return;
  // stamp pending inputs with the tick they are applied on, record them
  const tick = sim.tickCount;
  const stamped = pendingInputs.map(ev => [tick, ev[0], ev[1], ev[2]]);
  pendingInputs = [];
  recordedInputs.push(...stamped);
  handleEvents(S.stepSim(sim, stamped));
  trail.unshift({ x: sim.player.x, y: sim.player.y });
  if (trail.length > 140) trail.pop();
  if (sim.tickCount % 60 === 0) saveReplaySnapshot();
  syncHud();
  if (sim.over) gameOver();
}

// ---------- draw ----------
function drawSprite(im, x, y, w, alpha = 1, rot = 0){
  if (!im || !im.complete || !im.naturalWidth) return;
  const h = w * im.naturalHeight / im.naturalWidth;
  ctx.save(); ctx.globalAlpha = alpha; ctx.translate(x, y); ctx.rotate(rot);
  ctx.drawImage(im, -w / 2, -h / 2, w, h); ctx.restore();
}
function glow(x, y, r, color){
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.29); ctx.fill();
}
function draw(t){
  const run = sim.run, player = sim.player, igloo = sim.igloo;
  ctx.save();
  if (shake > 0) ctx.translate(drand(-shake, shake), drand(-shake, shake));
  if (img.bg.complete && img.bg.naturalWidth) ctx.drawImage(img.bg, 0, 0, W, H);
  else { ctx.fillStyle = '#071a30'; ctx.fillRect(0, 0, W, H); }
  ctx.globalCompositeOperation = 'screen';
  glow(330 + Math.sin(t * 0.24) * 60, 120, 430, 'rgba(64,224,190,0.13)');
  glow(980 + Math.cos(t * 0.19) * 70, 110, 460, 'rgba(150,110,255,0.12)');
  ctx.globalCompositeOperation = 'source-over';

  if (state !== 'menu') {
    const pulse = 1 + Math.sin(t * 3.2) * 0.05;
    // distant village: every delivered lantern lights one more window
    for (let i = 0; i < 16; i++) {
      const vx = 86 + i * 52, vy = 612 + ((i * 37) % 3) * 6;
      ctx.fillStyle = 'rgba(10,32,56,.38)';
      ctx.fillRect(vx - 12, vy, 24, 17);
      ctx.beginPath(); ctx.moveTo(vx - 15, vy + 1); ctx.lineTo(vx, vy - 11); ctx.lineTo(vx + 15, vy + 1); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(220,238,252,.42)';
      ctx.beginPath(); ctx.moveTo(vx - 15, vy + 1); ctx.lineTo(vx, vy - 11); ctx.lineTo(vx + 15, vy + 1); ctx.lineTo(vx + 10, vy + 1); ctx.lineTo(vx, vy - 7); ctx.lineTo(vx - 10, vy + 1); ctx.closePath(); ctx.fill();
      if (i < sim.delivered) glow(vx, vy + 9, 32, 'rgba(255,190,90,0.42)');
      ctx.fillStyle = i < sim.delivered ? 'rgba(255,217,138,.92)' : 'rgba(140,180,220,.28)';
      ctx.fillRect(vx - 3, vy + 5, 7, 8);
    }
    if (run.carried > 0) { ctx.strokeStyle = 'rgba(255,196,107,.9)'; ctx.lineWidth = 3;
      ctx.setLineDash([10,9]); ctx.beginPath();
      ctx.arc(igloo.x, igloo.y - 28, 96 * pulse, 0, 6.29); ctx.stroke(); ctx.setLineDash([]); }
    glow(igloo.x, igloo.y - 30, 150, 'rgba(255,180,80,0.20)');
    drawSprite(img.igloo, igloo.x, igloo.y, 225);
    sim.orbs.forEach(o => {
      const y = o.y + Math.sin(t * 2.4 + o.p) * 9;
      glow(o.x, y, 64, 'rgba(80,240,215,0.30)');
      drawSprite(img.orb, o.x, y, 62 * pulse);
    });
    sim.lanterns.forEach(l => {
      const y = l.y + Math.sin(t * 2 + l.p) * 10;
      const fading = l.life !== Infinity && l.life < 1.2;
      glow(l.x, y, 86, 'rgba(255,190,90,0.38)');
      drawSprite(img.lantern, l.x, y, 74, fading ? (Math.floor(t * 10) % 2 ? 0.35 : 0.9) : 1,
                 Math.sin(t * 1.7 + l.p) * 0.07);
      ctx.fillStyle = 'rgba(255,226,174,.95)'; ctx.font = '700 15px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(l.life === Infinity ? 'LANTERN' : 'LANTERN ' + Math.ceil(l.life) + 's', l.x, y + 58);
    });
    sim.storms.forEach(s => {
      const y = s.y + Math.sin(t * 2.2 + s.p) * 7;
      glow(s.x, y, 96, 'rgba(130,90,255,0.22)');
      drawSprite(img.storm, s.x, y, s.r * 2.55, 0.97, Math.sin(t * 1.4 + s.p) * 0.04);
    });
    // incoming-storm warning: which edge, at what height
    if (state === 'playing' && sim.pendingStorm && sim.stormT <= 1.5) {
      const fromLeft = sim.pendingStorm.x < 0;
      const wx = fromLeft ? 44 : W - 44, wy = sim.pendingStorm.y;
      if (Math.floor(t * 4) % 2 === 0) {
        ctx.fillStyle = 'rgba(255,157,180,.95)'; ctx.font = '800 26px system-ui'; ctx.textAlign = 'center';
        ctx.fillText(fromLeft ? '⚠ STORM →' : '← STORM ⚠', wx + (fromLeft ? 52 : -52), wy);
      }
    }
    // Act II wind indicator (flashes 2s before the wind flips)
    if (state === 'playing' && S.actAt(sim.elapsed).wind > 0) {
      const toFlip = 6 - ((sim.elapsed - 25) % 6);
      const warn = toFlip <= 2;
      ctx.fillStyle = warn && Math.floor(t * 5) % 2 ? 'rgba(255,157,180,.95)' : 'rgba(207,238,255,.9)';
      ctx.font = '800 20px system-ui'; ctx.textAlign = 'center';
      ctx.fillText((sim.windDir > 0 ? 'WIND →→→' : '←←← WIND') +
                   (warn ? '  flipping in ' + Math.ceil(toFlip) + 's' : ''), W / 2, 44);
    }
    // drawn aurora ribbon (stroke kept separate from consumed path)
    const ribbon = sim.stroke.length > sim.path.length ? sim.stroke : sim.path;
    if (ribbon.length > 1) {
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      [[17,'rgba(95,242,208,0.16)'],[9,'rgba(124,199,255,0.30)'],[4,'rgba(220,255,248,0.85)']]
      .forEach(([lw, col]) => {
        ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.beginPath();
        ctx.moveTo(player.x, player.y);
        ribbon.forEach(p => ctx.lineTo(p.x, p.y)); ctx.stroke();
      });
      const end = ribbon[ribbon.length - 1];
      glow(end.x, end.y, 44, 'rgba(95,242,208,0.45)');
    }
    const blink = sim.invuln > 0 && Math.floor(t * 14) % 2 === 0;
    const tilt = clamp(player.vy / 1400, -0.24, 0.24) * (player.face > 0 ? 1 : -1);
    glow(player.x + player.face * 52, player.y + 8, 96, 'rgba(255,190,90,0.30)');
    if (run.fever > 0) {
      glow(player.x, player.y, 190, 'rgba(255,150,60,0.30)');
      ctx.strokeStyle = 'rgba(255,180,107,.85)'; ctx.lineWidth = 3;
      ctx.setLineDash([12,8]); ctx.beginPath();
      ctx.arc(player.x, player.y, 86 * pulse, 0, 6.29); ctx.stroke(); ctx.setLineDash([]);
    }
    drawSprite(player.face > 0 ? img.lofi : img['lofi-left'],
      player.x, player.y + Math.sin(player.bob) * 6, 168, blink ? 0.35 : 1, tilt);
    // lantern train trailing behind Lofi + count badge
    for (let i = run.carried - 1; i >= 0; i--) {
      const tp = trail[Math.min(trail.length - 1, 16 * (i + 1))] || player;
      const lx = tp.x - player.face * 30, ly = tp.y - 34 + Math.sin(t * 4 + i) * 5;
      glow(lx, ly, 58, 'rgba(255,190,90,0.42)');
      drawSprite(img.lantern, lx, ly, 46);
    }
    if (run.carried > 0) {
      const bx = player.x + player.face * 66, by = player.y - 86;
      ctx.fillStyle = 'rgba(4,18,36,.78)'; ctx.strokeStyle = 'rgba(255,196,107,.9)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(bx, by, 21, 0, 6.29); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#ffe2ae'; ctx.font = '800 17px system-ui'; ctx.textAlign = 'center';
      ctx.fillText('×' + run.carried, bx, by + 6);
    }
    particles.forEach(p => {
      ctx.globalAlpha = 1 - p.t / p.life; ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.29); ctx.fill();
    });
    ctx.globalAlpha = 1; ctx.textAlign = 'center';
    floaters.forEach(f => {
      ctx.globalAlpha = 1 - f.t / 1.25; ctx.font = '800 24px system-ui';
      ctx.fillStyle = f.color; ctx.shadowColor = 'rgba(0,0,0,.7)'; ctx.shadowBlur = 8;
      ctx.fillText(f.text, f.x, f.y); ctx.shadowBlur = 0;
    });
    ctx.globalAlpha = 1;
  } else {
    const y = 350 + Math.sin(t * 1.5) * 16;
    glow(950, y, 240, 'rgba(255,190,90,0.18)');
    drawSprite(img.lofi, 950, y, 470, 1, Math.sin(t * 1.1) * 0.03);
    drawSprite(img.orb, 735, 205 + Math.sin(t * 2.2) * 12, 74);
    drawSprite(img.lantern, 1165, 520 + Math.sin(t * 1.8) * 10, 84);
  }
  ctx.fillStyle = 'rgba(255,255,255,.85)';
  snow.forEach(s => { ctx.globalAlpha = 0.35 + 0.4 * Math.abs(Math.sin(t + s.p));
    ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.29); ctx.fill(); });
  ctx.globalAlpha = 1;
  ctx.restore();
}

snow = Array.from({ length: 130 }, () => ({ x: drand(0, W), y: drand(0, H),
  r: drand(0.8, 2.6), s: drand(14, 46), p: drand(0, 6.28) }));
updateBest();
let last = performance.now(), acc = 0;
function frame(now){
  acc += Math.min(0.25, (now - last) / 1000); last = now;
  while (acc >= CONFIG.step) { fixedUpdate(); acc -= CONFIG.step; }
  draw(now / 1000);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
})();

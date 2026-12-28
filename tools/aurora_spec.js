/* LOFI: AURORA RELAY — spec acceptance tests.
   Logic under test is sim.js, the same file the browser loads.
   Run: node tools/aurora_spec.js */
'use strict';
const S = require('../sim.js');
const { CONFIG, makeRng, dailySeed, lanternScore, rank, timeBonus,
        findLoop, inside, newRun, onOrb, onLantern, onDeliver, onStormHit } = S;

let fail = 0;
const check = (name, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (!ok) fail++; };
const r = newRun();
for (let i = 0; i < 100; i++) { onLantern(r); onDeliver(r); }
check('tong thoi gian cong them <= 25s', r.timeLeft === 100);
check('thuong 3 chuyen dau 5,3,2', timeBonus(0,0) + timeBonus(1,5) + timeBonus(2,8) === 10);
check('giao 5 den = 12000', lanternScore(5) === 12000);
check('giao 1 den = 800', lanternScore(1) === 800);
const c = newRun(); for (let i = 0; i < 20; i++) onOrb(c);
check('combo toi da 8', c.combo === 8);
const f = newRun(); for (let i = 0; i < 8; i++) onOrb(f);
check('8 cau thi vao Fever', f.fever === 6 && onStormHit(f) === 0 && f.hearts === 3);
const h = newRun(); for (let i = 0; i < 9; i++) onLantern(h);
check('toi da 5 den', h.carried === 5);
check('trung bao roi 2 den', onStormHit(h) === 2 && h.carried === 3 && h.hearts === 2);
const circle = Array.from({length: 25}, (_, i) =>
  ({x: 300 + 100 * Math.cos(i / 24 * 2 * Math.PI), y: 300 + 100 * Math.sin(i / 24 * 2 * Math.PI)}));
const loop = findLoop(circle);
check('nhan dien vong kin', !!loop && inside({x:300,y:300}, loop) && !inside({x:600,y:300}, loop));
check('duong thang khong phai vong', findLoop(circle.map((_, i) => ({x: i * 20, y: 100}))) === null);
const a = makeRng(42), b = makeRng(42);
check('cung seed cung ket qua', [1,2,3,4,5].every(() => a() === b()));
check('hang tam 0/3000/8000/16000/28000/45000',
  rank(0)==='Snow Cub'&&rank(2999)==='Snow Cub'&&rank(3000)==='Snow Scout'&&
  rank(8000)==='Flurry Friend'&&rank(16000)==='Lantern Runner'&&
  rank(28000)==='Code Yeti'&&rank(45000)==='Aurora Keeper');
check('lanternRespawnSec = 6', CONFIG.lanternRespawnSec === 6);
const fv = newRun(); for (let i = 0; i < 8; i++) onOrb(fv);
for (let i = 0; i < 8; i++) onOrb(fv); // eaten during Fever
check('cau an trong Fever khong tinh streak', fv.streak === 0 && fv.fever === 6);
check('dailySeed on dinh trong ngay', dailySeed(new Date('2026-12-24T01:00:00Z')) === dailySeed(new Date('2026-12-24T23:00:00Z')));
check('dailySeed khac ngay thi khac', dailySeed(new Date('2026-12-24T12:00:00Z')) !== dailySeed(new Date('2026-12-25T12:00:00Z')));
process.exitCode = fail ? 1 : 0;

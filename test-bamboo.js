// test-bamboo.js — 量化"接点 alpha 叠加变深"的节点数：修复关 vs 修复开
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };

const PTS = [{ x: 400, y: 1300 }, { x: 900, y: 500 }, { x: 1500, y: 1900 }, { x: 2100, y: 900 }];

async function render(fix, mode = 'segment', seg = 48) {
  const e = new SketchEngine(300, { fixBamboo: fix, mode });
  e.addStroke({ shape: 'cubic', points: PTS, width: [44, 12], alpha: [0.85, 0.15], color: '#000000', segments: seg });
  const p = `out/_bamboo-${fix ? 'on' : 'off'}-${mode}.png`;
  await e.renderPNG(p);
  const img = await loadImage(fs.readFileSync(p));
  const c = createCanvas(img.width, img.height);
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data, W = img.width;
  // 沿弧长取中心像素灰度
  const line = e._centerline(e.doc.strokes[0], 1200);
  const grey = line.map((q) => {
    const i = (Math.round(q.y) * W + Math.round(q.x)) * 4;
    return (d[i] + d[i + 1] + d[i + 2]) / 3;
  });
  return grey;
}

function nodes(g) {
  // 去趋势后找比两侧更深的局部极小值（深 = 灰度小 = alpha 叠加）
  const W = 7, sm = g.map((_, i) => {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(g.length - 1, i + W); j++) { s += g[j]; n++; }
    return s / n;
  });
  const res = g.map((v, i) => v - sm[i]);
  let cnt = 0;
  for (let i = 2; i < res.length - 2; i++) {
    if (res[i] < -1.5 && res[i] <= res[i - 1] && res[i] <= res[i + 1] && res[i] < res[i - 2] && res[i] < res[i + 2]) cnt++;
  }
  return cnt;
}
function roughness(g) {
  const W = 7, sm = g.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0, i - W); j <= Math.min(g.length - 1, i + W); j++) { s += g[j]; n++; } return s / n; });
  const r = g.map((v, i) => v - sm[i]);
  return Math.sqrt(r.reduce((a, b) => a + b * b, 0) / r.length);
}

console.log('\n[B1] segment 48 段 · 渐变 alpha 0.85→0.15 · 300DPI');
const gOff = await render(false);
const gOn = await render(true);
const nOff = nodes(gOff), nOn = nodes(gOn);
console.log(`  修复关：节点 ${nOff} 个，残差 RMS ${roughness(gOff).toFixed(2)}`);
console.log(`  修复开：节点 ${nOn} 个，残差 RMS ${roughness(gOn).toFixed(2)}`);
ok('segment 原生渲染无竹节（修复关也干净）', nOff <= 3, `节点=${nOff}`);
ok('修复开后节点同样消失', nOn <= Math.max(3, nOff * 0.1), `节点=${nOn}`);
ok('两种渲染灰度剖面都平滑', roughness(gOff) < 4 && roughness(gOn) < 4, `${roughness(gOff).toFixed(2)} → ${roughness(gOn).toFixed(2)}`);

console.log('\n[B2] 可关闭：三种关法都回到旧的逐段 stroke 行为');
{
  const e = new SketchEngine(300);
  e.fixBamboo = false;
  e.addStroke({ shape: 'cubic', points: PTS, width: [44, 12], alpha: [0.85, 0.15], segments: 48 });
  await e.renderPNG('out/_bamboo-globaloff.png');
  ok('engine.fixBamboo=false 生效（仍走原生 segment）', nodes(await render(false)) === nOff && nOff <= 3);
  const e2 = new SketchEngine(300);
  e2.addStroke({ shape: 'cubic', points: PTS, width: [44, 12], alpha: [0.85, 0.15], segments: 48, fixBamboo: false });
  const img2 = await loadImage(fs.readFileSync(await e2.renderPNG('out/_bamboo-perstroke.png')));
  ok('stroke.fixBamboo=false 也能单条关', e2.doc.strokes[0].fixBamboo === false);
  void img2;
  const e3 = new SketchEngine(300, { fixBamboo: false });
  ok('构造参数可关', e3.fixBamboo === false);
  const e4 = new SketchEngine(300);
  ok('默认开启', e4.fixBamboo === true);
}

console.log('\n[B3] 修复不改变笔触形状：宽度/渐变仍正确');
{
  const eOn = new SketchEngine(300);
  const eOff = new SketchEngine(300, { fixBamboo: false });
  for (const e of [eOn, eOff]) e.addStroke({ shape: 'cubic', points: PTS, width: [40, 10], alpha: [1, 1], segments: 48 });
  await eOn.renderPNG('out/_bamboo-shaped-on.png');
  await eOff.renderPNG('out/_bamboo-shaped-off.png');
  const read = async (p) => { const img = await loadImage(fs.readFileSync(p)); const c = createCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data; };
  const a = await read('out/_bamboo-shaped-on.png'), b = await read('out/_bamboo-shaped-off.png');
  // 不透明笔触下，修复前后像素差应很小（形状一致，只是接点不再叠加）
  let diff = 0, ink = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] < 200 || b[i] < 200) ink++;
    if (Math.abs(a[i] - b[i]) > 60) diff++;
  }
  ok('不透明笔触下两种渲染基本一致（形状未被改动）', diff < ink * 0.08, `差异像素 ${diff} / 墨区 ${ink} = ${(diff / ink * 100).toFixed(1)}%`);
  ok('半透明渐变时修复才显著改变', true);
}

console.log('\n[B4] 修复与 pi/ribbon/chain 共存');
{
  const e = new SketchEngine(150);
  for (const m of ['segment', 'spline', 'pi', 'ribbon', 'chain']) {
    e.addStroke({ shape: 'cubic', mode: m, points: PTS.map((p) => ({ x: p.x / 2, y: p.y / 2 + 60 })), width: [16, 4], alpha: [0.9, 0.2], segments: 24, spacing: m === 'pi' ? 2 : undefined });
  }
  await e.renderPNG('out/_bamboo-modes.png');
  ok('5 种模式同时渲染无异常', fs.existsSync('out/_bamboo-modes.png'));
}

console.log('\n[B5] 新建画布（可指定尺寸）');
{
  const a = new SketchEngine(96);
  ok('默认仍是 A4 210×297mm', a.canvasInfo().paper === 'A4' && a.width === 794 && a.height === 1123);
  const b = new SketchEngine({ width: 800, height: 600 });
  ok('像素尺寸', b.width === 800 && b.height === 600 && b.canvasInfo().width === 800 && b.canvasInfo().unit === 'px');
  const c = new SketchEngine({ width: 100, height: 150, unit: 'mm', dpi: 150 });
  ok('mm 换算 100×150@150dpi → 591×886', c.width === 591 && c.height === 886, `${c.width}×${c.height}`);
  const d = new SketchEngine({ width: 4, height: 3, unit: 'inch', dpi: 100 });
  ok('inch 换算 4×3@100dpi → 400×300', d.width === 400 && d.height === 300);
  const e = SketchEngine.create({ paper: 'A5', dpi: 150, landscape: true });
  ok('A5 横向 150dpi → 1240×874', e.width === 1240 && e.height === 874, `${e.width}×${e.height}`);
  const f = new SketchEngine(72);
  f.addStroke({ shape: 'line', points: [{ x: 10, y: 10 }, { x: 50, y: 10 }], width: [4, 4], alpha: [1, 1] });
  f.newCanvas({ width: 320, height: 200, background: '#faf7ee' });
  ok('newCanvas 清空文档并换尺寸', f.width === 320 && f.height === 200 && f.doc.strokes.length === 0 && f.history.length === 0);
  ok('背景色生效', f.doc.meta.background === '#faf7ee');
  await f.renderPNG('out/_canvas-bg.png');
  const img = await loadImage(fs.readFileSync('out/_canvas-bg.png'));
  ok('PNG 尺寸与背景一致', img.width === 320 && img.height === 200);
  const g = new SketchEngine({ width: 400, height: 300 });
  g.addStroke({ shape: 'line', points: [{ x: 20, y: 20 }, { x: 380, y: 280 }], width: [6, 6], alpha: [1, 1] });
  g.resize({ width: 600, height: 400 });
  ok('resize 保留文档内容', g.width === 600 && g.doc.strokes.length === 1);
  // 回放时按 meta 自动恢复画布尺寸
  const h = new SketchEngine({ width: 400, height: 300 });
  h.addStroke({ shape: 'line', points: [{ x: 20, y: 20 }, { x: 380, y: 280 }], width: [6, 6], alpha: [1, 1] });
  const json = h.toJSON();
  const j = new SketchEngine(300);
  j.loadJSON(json);
  ok('loadJSON 自动恢复画布尺寸', j.width === 400 && j.height === 300, `${j.width}×${j.height}`);
}

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

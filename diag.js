// diag.js — 复现"曲线中一颗颗圆点"：沿中心线法向量宽度，找周期性凸峰
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';
const { Path2D } = await import('@napi-rs/canvas');

async function render(mode, extra = {}, seg = 48) {
  const e = new SketchEngine(300);
  e.addStroke({
    shape: 'cubic', color: '#000000',
    points: [{x:600,y:1200},{x:1100,y:700},{x:1700,y:1700},{x:2200,y:1000}],
    width: [40, 12], alpha: [1, 1], segments: seg, mode, ...extra,
  });
  const p = `out/diag-${mode}.png`;
  await e.renderPNG(p);
  const img = await loadImage(fs.readFileSync(p));
  const c = createCanvas(img.width, img.height); const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  return { p, data: x.getImageData(0, 0, img.width, img.height).data, w: img.width, h: img.height, eng: e };
}

// 沿曲线取法向宽度剖面
function widths(img, eng) {
  const s = eng.doc.strokes[0];
  const N = 600, out = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const pt = eng._sample(s.points, s.shape, t);
    const pt2 = eng._sample(s.points, s.shape, Math.min(1, t + 1e-4));
    let tx = pt2.x - pt.x, ty = pt2.y - pt.y;
    const m = Math.hypot(tx, ty) || 1; tx /= m; ty /= m;
    const nx = -ty, ny = tx;
    let span = 0;
    for (const dir of [1, -1]) {
      for (let k = 1; k <= 90; k++) {
        const px = Math.round(pt.x + nx * k * dir), py = Math.round(pt.y + ny * k * dir);
        if (px < 0 || py < 0 || px >= img.w || py >= img.h) break;
        const idx = (py * img.w + px) * 4;
        if ((img.data[idx] + img.data[idx+1] + img.data[idx+2]) / 3 < 128) span = k; else break;
      }
    }
    out.push(span);
  }
  return out;
}

function report(name, arr) {
  // 去趋势（滑动均值 25）后看残差峰：圆头鼓点表现为沿弧长的周期性凸起
  const W = 25, sm = arr.map((_, i) => {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(arr.length - 1, i + W); j++) { s += arr[j]; n++; }
    return s / n;
  });
  const res = arr.map((v, i) => v - sm[i]);
  const rms = Math.sqrt(res.reduce((a, b) => a + b * b, 0) / res.length);
  let peaks = 0;
  for (let i = 2; i < res.length - 2; i++) if (res[i] > 1.2 && res[i] >= res[i-1] && res[i] >= res[i+1] && res[i] > res[i-2] && res[i] > res[i+2]) peaks++;
  console.log(`  ${name.padEnd(9)} 半宽均值 ${(arr.reduce((a,b)=>a+b,0)/arr.length).toFixed(1)}px  去趋势残差RMS ${rms.toFixed(2)}  鼓点峰数 ${peaks}`);
  return rms;
}

console.log('沿弧长 601 个采样点的法向半宽剖面（300 DPI，48 段，宽 40→12）：');
for (const [mode, extra] of [['segment', {}], ['pi', {}], ['pi', { spacing: 2 }], ['ribbon', {}], ['chain', {}], ['stamp', {}], ['sketchy', {}]]) {
  const img = await render(mode, extra);
  report(mode + (extra.spacing ? `@${extra.spacing}` : ''), widths(img, img.eng));
}

import fs from 'fs';
import { createCanvas, loadImage, Path2D } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';
const CURVE = { shape: 'cubic', color: '#000000', points: [{x:600,y:1200},{x:1100,y:700},{x:1700,y:1700},{x:2200,y:1000}], width: [40,12], alpha: [1,1] };
async function measure(mode, seg) {
  const e = new SketchEngine(300);
  e.addStroke({ ...CURVE, segments: seg, mode });
  await e.renderPNG('out/_d.png');
  const img = await loadImage(fs.readFileSync('out/_d.png'));
  const c = createCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const data = x.getImageData(0, 0, img.width, img.height).data, w = img.width;
  const N = 600, arr = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, pt = e._sample(CURVE.points, 'cubic', t), q = e._sample(CURVE.points, 'cubic', Math.min(1, t + 1e-4));
    let tx = q.x - pt.x, ty = q.y - pt.y; const m = Math.hypot(tx, ty) || 1; tx /= m; ty /= m;
    let sp = 0;
    for (const dir of [1, -1]) for (let k = 1; k <= 90; k++) {
      const px = Math.round(pt.x - ty * k * dir), py = Math.round(pt.y + tx * k * dir);
      const idx = (py * w + px) * 4;
      if ((data[idx]+data[idx+1]+data[idx+2])/3 < 128) sp = k; else break;
    }
    arr.push(sp);
  }
  const W = 15, sm = arr.map((_, i) => { let s = 0, n = 0; for (let j = Math.max(0,i-W); j <= Math.min(arr.length-1,i+W); j++) { s += arr[j]; n++; } return s/n; });
  const res = arr.map((v,i) => v - sm[i]);
  return Math.sqrt(res.reduce((a,b)=>a+b*b,0)/res.length);
}
console.log('法向半宽的局部抖动 RMS（越小越平滑）');
console.log('segments  segment   ribbon    chain');
for (const seg of [12, 24, 48, 96, 192, 384]) {
  const a = await measure('segment', seg), b = await measure('ribbon', seg), c = await measure('chain', seg);
  console.log(`   ${String(seg).padStart(3)}    ${a.toFixed(2)}     ${b.toFixed(2)}     ${c.toFixed(2)}`);
}

import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

const PTS = [{ x: 400, y: 1300 }, { x: 900, y: 500 }, { x: 1500, y: 1900 }, { x: 2100, y: 900 }];
// 用真实采样点定位裁切区
const probe = new SketchEngine({ width: 2400, height: 2000 });
probe.addStroke({ id: 'p', shape: 'cubic', points: PTS, width: [44, 12], alpha: [0.85, 0.15], segments: 48 });
const cl = probe._centerline(probe.doc.strokes[0], 600);
const seg = cl.slice(Math.round(cl.length * 0.06), Math.round(cl.length * 0.22));
const xs = seg.map((q) => q.x), ys = seg.map((q) => q.y);
const PAD = 55;
const crop = {
  sx: Math.round(Math.min(...xs) - PAD), sy: Math.round(Math.min(...ys) - PAD),
  sw: Math.round(Math.max(...xs) - Math.min(...xs) + PAD * 2),
  sh: Math.round(Math.max(...ys) - Math.min(...ys) + PAD * 2),
};
console.log('裁切区', crop);
const out = [];
for (const [fix, label] of [[false, '修复关（旧：46 处接缝/鼓点）'], [true, '修复开（0 处，渐变连贯）']]) {
  const e = new SketchEngine({ width: 2400, height: 2000, background: '#ffffff' });
  if (!fix) e.fixBamboo = false;
  e.addStroke({ shape: 'cubic', points: PTS, width: [44, 12], alpha: [0.85, 0.15], color: '#111827', segments: 48 });
  const f = `out/_cs-${fix ? 'on' : 'off'}.png`;
  await e.renderPNG(f);
  const img = await loadImage(fs.readFileSync(f));
  const Z = 2, { sx, sy, sw, sh } = crop;
  const c = createCanvas(sw * Z, sh * Z); const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.imageSmoothingEnabled = false;
  x.drawImage(img, sx, sy, sw, sh, 0, 0, sw * Z, sh * Z);
  const o = `out/_csz-${fix ? 'on' : 'off'}.png`;
  fs.writeFileSync(o, c.toBuffer('image/png'));
  out.push({ file: o, label });
}
const tiles = await Promise.all(out.map(async (t) => ({ ...t, img: await loadImage(fs.readFileSync(t.file)) })));
const W = crop.sw * 2, rowH = crop.sh * 2 + 40;
const c = createCanvas(W, rowH * 2); const x = c.getContext('2d');
x.fillStyle = '#e2e8f0'; x.fillRect(0, 0, W, rowH * 2);
tiles.forEach((t, i) => {
  x.drawImage(t.img, 0, i * rowH + 40);
  x.fillStyle = '#0f172a'; x.font = '22px sans-serif';
  x.fillText(t.label, 12, i * rowH + 28);
});
fs.writeFileSync('out/展示-渐变断线修复.png', c.toBuffer('image/png'));
console.log('生成 out/展示-渐变断线修复.png');

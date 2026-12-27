import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';
import path from 'path';
const PIC = path.resolve('assets/pic.png');

const cases = [
  ['#ffffff', '底色 #ffffff（默认不透明）'],
  ['#ffffff80', '底色 #ffffff80（半透明）'],
  ['#00000000', '底色 #00000000（全透明）'],
  ['#1e3a8a', '底色 #1e3a8a（深蓝）'],
];
const tiles = [];
for (const [bg, label] of cases) {
  const e = new SketchEngine({ width: 420, height: 240, background: bg });
  e.addStroke({ shape: 'cubic', points: [{ x: 40, y: 170 }, { x: 150, y: 70 }, { x: 270, y: 200 }, { x: 390, y: 90 }], width: [14, 4], alpha: [1, 0.6], color: '#dc2626' });
  e.addImage({ path: PIC, center: { x: 120, y: 70 }, leftTop: { x: 80, y: 45 }, rightBottom: { x: 160, y: 95 }, alpha: 0.8 });
  const f = `out/_bgtile-${bg.replace('#', '')}.png`;
  await e.renderPNG(f);
  tiles.push({ file: f, bg, label });
  console.log(bg, '→ alpha', e.doc.meta.backgroundAlpha);
}

// 拼到棋盘格上，透明区域会透出棋盘
const W = 420 * 2 + 30, H = 240 * 2 + 40 * 2 + 30;
const c = createCanvas(W, H); const x = c.getContext('2d');
x.fillStyle = '#e2e8f0'; x.fillRect(0, 0, W, H);
// 棋盘格
const S = 16;
for (let yy = 0; yy < H; yy += S) for (let xx = 0; xx < W; xx += S) {
  x.fillStyle = ((xx / S + yy / S) % 2 === 0) ? '#ffffff' : '#cbd5e1';
  x.fillRect(xx, yy, S, S);
}
const images = await Promise.all(tiles.map(async (t) => loadImage(fs.readFileSync(t.file))));
tiles.forEach((t, i) => {
  const cx = (i % 2) * 430 + 15, cy = Math.floor(i / 2) * 280 + 40;
  x.drawImage(images[i], cx, cy);
  x.fillStyle = '#0f172a'; x.font = '18px sans-serif';
  x.fillText(t.label, cx, cy - 14);
});
fs.writeFileSync('out/展示-透明底色.png', c.toBuffer('image/png'));
console.log('展示-透明底色.png 生成');

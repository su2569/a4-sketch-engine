import fs from 'fs';
import path from 'path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

const JPG = '/root/userdata/attachment/534f343c22b1a22b705b3d8a8aea95dd79ddfd07b4040f3412c25fca55f0ad92.jpg';
const A = path.resolve('assets');

// 造一份 QQ 式样本：jpg 内容 + .png 后缀
fs.copyFileSync(JPG, `${A}/qq-sample.png`);
const info = (p) => { const b = fs.readFileSync(p); return `${b.slice(0,4).toString('hex')} (.png 后缀)`; };
console.log('QQ 式样本文件头:', info(`${A}/qq-sample.png`));

async function build(file, out) {
  const e = new SketchEngine({ width: 1200, height: 800 });
  // 参考图：中心 (330,330)，缩放后 520×292
  const rec = e.addImage({
    path: file,
    center: { x: 330, y: 330 },
    leftTop: { x: 70, y: 184 },
    rightBottom: { x: 590, y: 476 },
  });
  console.log(`  插入 ${path.basename(file)} → ${rec.width}×${rec.height}, format=${rec.format}, center=(${rec.center.x},${rec.center.y})`);
  // 在图上叠笔迹（paper 层图片在下、笔迹在上）
  e.addStroke({ id: 'l1', shape: 'cubic', points: [{ x: 120, y: 640 }, { x: 400, y: 560 }, { x: 760, y: 700 }, { x: 1080, y: 600 }], width: [10, 3], alpha: [1, 0.4], color: '#1e293b' });
  e.addStroke({ id: 'l2', shape: 'line', points: [{ x: 120, y: 720 }, { x: 1080, y: 720 }], width: [4, 4], alpha: [1, 1], color: '#1e293b' });
  // 顶层小图（缩放后 160×90），验证 top 层盖住笔迹
  e.addImage({ path: `${A}/pic.png`, center: { x: 900, y: 300 }, leftTop: { x: 820, y: 255 }, rightBottom: { x: 980, y: 345 }, layer: 'top' });
  // 透明度 + 旋转的示例
  e.addImage({ path: `${A}/pic.png`, center: { x: 900, y: 470 }, leftTop: { x: 820, y: 425 }, rightBottom: { x: 980, y: 515 }, alpha: 0.55, rotation: 12 });
  e.autoDetectBlocks(30);
  e.fillBlock(e.doc.blocks[0].id, '#dbeafe', 0.35, 'hull');
  await e.renderPNG(out);
}

await build(JPG, 'out/展示-图片插入.png');
await build(`${A}/qq-sample.png`, 'out/展示-QQ后缀兼容.png');

// 两张并排
const [a, b] = await Promise.all(['out/展示-图片插入.png', 'out/展示-QQ后缀兼容.png'].map(async (f) => loadImage(fs.readFileSync(f))));
const c = createCanvas(2420, 830); const x = c.getContext('2d');
x.fillStyle = '#f1f5f9'; x.fillRect(0, 0, 2420, 830);
x.fillStyle = '#0f172a'; x.font = '26px sans-serif';
x.fillText('正常 .jpg', 20, 40); x.fillText('QQ 式：jpg 内容 + .png 后缀', 1230, 40);
x.drawImage(a, 10, 55); x.drawImage(b, 1210, 55);
fs.writeFileSync('out/展示-图片插入并排.png', c.toBuffer('image/png'));
console.log('生成完毕');

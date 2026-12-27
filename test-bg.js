// test-bg.js — 画布底色：8 位 hex（含透明）与半透明
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };

async function px(p) {
  const img = await loadImage(fs.readFileSync(p));
  const c = createCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  return { w: img.width, h: img.height, at: (i, j) => { const k = (j * img.width + i) * 4; return [d[k], d[k + 1], d[k + 2], d[k + 3]]; } };
}

console.log('\n[G1] 8 位 hex 底色（含透明）');
{
  const e = new SketchEngine({ width: 200, height: 100, background: '#00000000' });
  ok('meta.background 记录原值', e.doc.meta.background === '#00000000');
  ok('backgroundAlpha = 0', e.doc.meta.backgroundAlpha === 0);
  await e.renderPNG('out/_bg-transparent.png');
  const p = await px('out/_bg-transparent.png');
  ok('PNG 底色 alpha=0（真透明）', p.at(5, 5)[3] === 0, `${p.at(5, 5)}`);

  const h = new SketchEngine({ width: 200, height: 100, background: '#ff000080' });
  await h.renderPNG('out/_bg-half.png');
  const ph = await px('out/_bg-half.png');
  ok('#ff000080 → 红 128 alpha', ph.at(5, 5)[0] === 255 && ph.at(5, 5)[3] === 128, `${ph.at(5, 5)}`);

  const a = new SketchEngine({ width: 200, height: 100, background: '#ff8800' });
  await a.renderPNG('out/_bg-hex6.png');
  const pa = await px('out/_bg-hex6.png');
  ok('6 位 hex 不透明', pa.at(5, 5)[3] === 255 && pa.at(5, 5)[0] === 255 && pa.at(5, 5)[1] === 136, `${pa.at(5, 5)}`);

  const b = new SketchEngine({ width: 200, height: 100, background: '#f80' });
  await b.renderPNG('out/_bg-hex3.png');
  const pb = await px('out/_bg-hex3.png');
  ok('3 位 hex 也可用', pb.at(5, 5)[0] === 255 && pb.at(5, 5)[1] === 136, `${pb.at(5, 5)}`);
}

console.log('\n[G2] 透明底上绘制内容');
{
  const e = new SketchEngine({ width: 200, height: 100, background: '#00000000' });
  e.addStroke({ shape: 'line', points: [{ x: 20, y: 50 }, { x: 180, y: 50 }], width: [10, 10], alpha: [1, 1], color: '#ff0000' });
  await e.renderPNG('out/_bg-transparent-ink.png');
  const p = await px('out/_bg-transparent-ink.png');
  ok('笔迹处仍不透明红', p.at(100, 50)[0] === 255 && p.at(100, 50)[3] === 255, `${p.at(100, 50)}`);
  ok('空白处仍透明', p.at(5, 5)[3] === 0, `${p.at(5, 5)}`);
}

console.log('\n[G3] newCanvas / setBackground / resize 支持 8 位 hex');
{
  const e = new SketchEngine(96);
  e.newCanvas({ width: 100, height: 80, background: '#11223380' });
  ok('newCanvas 换底色', e.doc.meta.background === '#11223380' && Math.abs(e.doc.meta.backgroundAlpha - 128 / 255) < 1e-6, `${e.doc.meta.backgroundAlpha}`);
  e.setBackground('#00000000');
  e.render();
  ok('setBackground 支持 8 位', e.doc.meta.background === '#00000000');
  e.resize({ width: 150, height: 120 });
  ok('resize 保留底色', e.doc.meta.background === '#00000000');
  let err = '';
  try { e.setBackground('#12345'); } catch (ex) { err = ex.message; }
  ok('非法位数的 hex 报错', /3 \/ 4 \/ 6 \/ 8/.test(err), err);
}

console.log('\n[G4] 透明底 + 块填色 + 橡皮 + 图片');
{
  const e = new SketchEngine({ width: 300, height: 200, background: '#00000000' });
  e.addStroke({ id: 'a', shape: 'line', points: [{ x: 60, y: 100 }, { x: 240, y: 100 }], width: [6, 6], alpha: [1, 1], color: '#000000' });
  e.autoDetectBlocks(20);
  e.fillBlock('B1', '#ff0000', 1, 'hull');
  e.addEraser({ from: { x: 150, y: 100 }, to: { x: 150, y: 100 }, radius: 12 });
  await e.renderPNG('out/_bg-alpha-mix.png');
  const p = await px('out/_bg-alpha-mix.png');
  ok('块填色处不透明红', p.at(100, 105)[0] === 255 && p.at(100, 105)[3] === 255, `${p.at(100, 105)}`);
  ok('橡皮擦处恢复透明（不是白）', p.at(150, 100)[3] === 0, `${p.at(150, 100)}`);
  ok('空白处透明', p.at(10, 10)[3] === 0, `${p.at(10, 10)}`);
}

console.log('\n[G5] 与旧行为兼容');
{
  const e = new SketchEngine(96);
  ok('默认底色仍是 #ffffff', e.doc.meta.background === '#ffffff' && e.doc.meta.backgroundAlpha === 1);
  const p = await px(await e.renderPNG('out/_bg-default.png'));
  ok('默认白底不透明', p.at(5, 5)[0] === 255 && p.at(5, 5)[3] === 255);
  const json = e.toJSON();
  const b = new SketchEngine({ width: 10, height: 10 });
  b.loadJSON(json);
  ok('JSON 回放保留底色与 alpha', b.doc.meta.background === '#ffffff' && b.doc.meta.backgroundAlpha === 1);
  const c = new SketchEngine({ width: 100, height: 80, background: '#00000000' });
  const d = new SketchEngine({ width: 10, height: 10 });
  d.loadJSON(c.toJSON());
  ok('回放透明底', d.doc.meta.background === '#00000000' && d.doc.meta.backgroundAlpha === 0);
}

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

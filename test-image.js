// test-image.js — 图片插入（含 QQ 后缀与内容不一致兼容）
import fs from 'fs';
import path from 'path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };
const A = path.resolve('assets');

async function read(p) {
  const img = await loadImage(fs.readFileSync(p));
  const c = createCanvas(img.width, img.height);
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  return { w: img.width, h: img.height, at: (px, py) => { const i = (py * img.width + px) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; } };
}

/* ---- 造素材 ---- */
const src = createCanvas(200, 100);
const sc = src.getContext('2d');
sc.fillStyle = '#1d4ed8'; sc.fillRect(0, 0, 200, 100);
sc.fillStyle = '#f59e0b'; sc.fillRect(0, 0, 100, 50);
fs.writeFileSync(`${A}/pic.png`, src.toBuffer('image/png'));
fs.writeFileSync(`${A}/pic.jpg`, src.toBuffer('image/jpeg'));
// QQ 式：jpg 内容 + .png 后缀
fs.writeFileSync(`${A}/qq-jpg-as-png.png`, src.toBuffer('image/jpeg'));
// 反向：png 内容 + .jpg 后缀
fs.writeFileSync(`${A}/png-as-jpg.jpg`, src.toBuffer('image/png'));
// 不支持的格式（GIF 头 + 假数据）
const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32, 7)]);
fs.writeFileSync(`${A}/fake.png`, gif);
fs.writeFileSync(`${A}/noext_png`, src.toBuffer('image/png'));

console.log('\n[I1] 基本插入与定位（center + leftTop/rightBottom）');
const e = new SketchEngine({ width: 600, height: 400 });
const rec = e.addImage({ path: `${A}/pic.png`, center: { x: 300, y: 200 }, leftTop: { x: 200, y: 150 }, rightBottom: { x: 400, y: 250 } });
ok('返回记录含尺寸/中心/四角', rec.width === 200 && rec.height === 100 && rec.center.x === 300 && rec.leftTop.x === 200 && rec.rightBottom.x === 400);
ok('format 取自文件头 = png', rec.format === 'png');
await e.renderPNG('out/_img-basic.png');
let p = await read('out/_img-basic.png');
ok('图片画在中心', p.at(300, 200)[2] > 150 && p.at(300, 200)[0] < 90, `${p.at(300, 200)}`);
ok('左上角区域是黄色块', p.at(230, 165)[0] > 180 && p.at(230, 165)[2] < 90, `${p.at(230, 165)}`);
ok('图片范围外是白纸', p.at(100, 100)[0] === 255 && p.at(100, 100)[2] === 255, `${p.at(100, 100)}`);
ok('左下角超出图片边界（y=260 为白）', p.at(300, 260)[0] === 255, `${p.at(300, 260)}`);

console.log('\n[I2] 三种尺寸写法');
{
  const a = new SketchEngine({ width: 600, height: 400 });
  const r1 = a.addImage({ path: `${A}/pic.png`, center: { x: 300, y: 200 } });
  ok('只给 center → 用原图尺寸 200×100', r1.width === 200 && r1.height === 100);
  const r2 = a.addImage({ path: `${A}/pic.png`, leftTop: { x: 100, y: 50 }, rightBottom: { x: 300, y: 150 } });
  ok('只给 leftTop/rightBottom → 中心取中点', r2.center.x === 200 && r2.center.y === 100 && r2.width === 200 && r2.height === 100);
  const r3 = a.addImage({ path: `${A}/pic.png`, center: { x: 450, y: 300 }, leftTop: { x: 0, y: 0 }, rightBottom: { x: 100, y: 50 } });
  ok('center 与角点同时给 → center 定位、角点定尺寸', r3.width === 100 && r3.height === 50 && r3.center.x === 450);
  ok('位置参数写法可用', (() => { const z = new SketchEngine({ width: 300, height: 300 }); const r = z.addImage(`${A}/pic.png`, { x: 150, y: 150 }, { x: 50, y: 100 }, { x: 250, y: 200 }); return r.width === 200 && r.center.x === 150; })());
}

console.log('\n[I3] QQ 兼容：后缀与内容不一致');
{
  const a = new SketchEngine({ width: 600, height: 400 });
  const r = a.addImage({ path: `${A}/qq-jpg-as-png.png`, center: { x: 300, y: 200 }, leftTop: { x: 200, y: 150 }, rightBottom: { x: 400, y: 250 } });
  ok('jpg 内容 + .png 后缀可以插入（QQ 场景）', r && r.format === 'jpeg' && r.width === 200, JSON.stringify({ f: r?.format }));
  await a.renderPNG('out/_img-qq.png');
  const p2 = await read('out/_img-qq.png');
  ok('QQ 图正确渲染出像素', p2.at(300, 200)[2] > 140 && p2.at(300, 200)[0] < 110, `${p2.at(300, 200)}`);
  const b = new SketchEngine({ width: 600, height: 400 });
  const r2 = b.addImage({ path: `${A}/png-as-jpg.jpg`, center: { x: 300, y: 200 } });
  ok('png 内容 + .jpg 后缀也可插入', r2.format === 'png');
  const c = new SketchEngine({ width: 600, height: 400 });
  const r3 = c.addImage({ path: `${A}/noext_png`, center: { x: 300, y: 200 } });
  ok('无扩展名但内容是 PNG 也接受', r3.format === 'png' && r3.width === 200);
  const d = new SketchEngine({ width: 600, height: 400 });
  let err = '';
  try { d.addImage({ path: `${A}/fake.png`, center: { x: 300, y: 200 } }); } catch (ex) { err = ex.message; }
  ok('GIF 内容但 .png 后缀 → 拒绝并说明真实格式', /GIF/i.test(err), err);
  let err2 = '';
  try { d.addImage({ path: 'assets/pic.png', center: { x: 1, y: 1 } }); } catch (ex) { err2 = ex.message; }
  ok('相对路径 → 拒绝', /绝对路径/.test(err2));
  let err3 = '';
  try { d.addImage({ path: `${A}/nope.png`, center: { x: 1, y: 1 } }); } catch (ex) { err3 = ex.message; }
  ok('文件不存在 → 拒绝', /不存在/.test(err3));
}

console.log('\n[I4] 图层顺序 / 透明度 / 旋转');
{
  // paper 层：笔迹盖在图片上方
  const a = new SketchEngine({ width: 400, height: 300 });
  a.addImage({ path: `${A}/pic.png`, center: { x: 200, y: 150 }, leftTop: { x: 100, y: 100 }, rightBottom: { x: 300, y: 200 }, layer: 'paper' });
  a.addStroke({ shape: 'line', points: [{ x: 100, y: 150 }, { x: 300, y: 150 }], width: [10, 10], alpha: [1, 1], color: '#000000' });
  await a.renderPNG('out/_img-layer-paper.png');
  const p3 = await read('out/_img-layer-paper.png');
  ok('paper 层：笔迹压在图片上（中心为黑）', p3.at(200, 150)[0] < 50, `${p3.at(200, 150)}`);
  ok('paper 层：图片可见（非黑处为蓝）', p3.at(200, 120)[2] > 140, `${p3.at(200, 120)}`);

  // top 层：图片盖住笔迹
  const b = new SketchEngine({ width: 400, height: 300 });
  b.addStroke({ shape: 'line', points: [{ x: 100, y: 150 }, { x: 300, y: 150 }], width: [10, 10], alpha: [1, 1], color: '#000000' });
  b.addImage({ path: `${A}/pic.png`, center: { x: 200, y: 150 }, leftTop: { x: 100, y: 100 }, rightBottom: { x: 300, y: 200 }, layer: 'top' });
  await b.renderPNG('out/_img-layer-top.png');
  const p4 = await read('out/_img-layer-top.png');
  ok('top 层：图片盖住笔迹（中心为蓝色）', p4.at(200, 150)[2] > 140 && p4.at(200, 150)[0] < 110, `${p4.at(200, 150)}`);

  // ink 层：可被橡皮擦
  const c = new SketchEngine({ width: 400, height: 300 });
  c.addImage({ path: `${A}/pic.png`, center: { x: 200, y: 150 }, leftTop: { x: 100, y: 100 }, rightBottom: { x: 300, y: 200 }, layer: 'ink' });
  c.addEraser({ from: { x: 200, y: 150 }, to: { x: 200, y: 150 }, radius: 20 });
  await c.renderPNG('out/_img-layer-ink.png');
  const p5 = await read('out/_img-layer-ink.png');
  ok('ink 层：橡皮可擦掉图片（擦除处露白）', p5.at(200, 150)[0] === 255 && p5.at(200, 150)[2] === 255, `${p5.at(200, 150)}`);
  ok('ink 层：未擦区域仍为图（蓝色区）', p5.at(200, 180)[2] > 140, `${p5.at(200, 180)}`);

  // alpha / rotation
  const d = new SketchEngine({ width: 400, height: 300 });
  d.addImage({ path: `${A}/pic.png`, center: { x: 200, y: 150 }, leftTop: { x: 100, y: 100 }, rightBottom: { x: 300, y: 200 }, alpha: 0.5 });
  await d.renderPNG('out/_img-alpha.png');
  const p6 = await read('out/_img-alpha.png');
  ok('alpha=0.5 半透明（蓝色被冲淡）', p6.at(200, 150)[2] > 170 && p6.at(200, 150)[0] > 90, `${p6.at(200, 150)}`);
  const f = new SketchEngine({ width: 400, height: 300 });
  f.addImage({ path: `${A}/pic.png`, center: { x: 200, y: 150 }, leftTop: { x: 100, y: 100 }, rightBottom: { x: 300, y: 200 }, rotation: 90 });
  await f.renderPNG('out/_img-rot.png');
  const p7 = await read('out/_img-rot.png');
  ok('rotation=90 后原横向框外(y=80)出现图 → 确实旋转了', p7.at(200, 80)[0] < 250 || p7.at(200, 80)[2] < 250, `${p7.at(200, 80)}`);
  ok('rotation=90 后原横向框内(x=110)变白 → 原位置空出', p7.at(110, 150)[0] === 255, `${p7.at(110, 150)}`);
}

console.log('\n[I5] 删除 / 清空 / 撤销 / 序列化');
{
  const e = new SketchEngine({ width: 400, height: 300 });
  const r = e.addImage({ path: `${A}/pic.png`, center: { x: 200, y: 150 } });
  ok('listImages 列出记录', e.listImages().length === 1 && e.listImages()[0].id === r.id);
  ok('removeImage 生效', e.removeImage(r.id) === 1 && e.doc.images.length === 0);
  e.undo();
  ok('删除可撤销', e.doc.images.length === 1);
  e.clearImages();
  ok('clearImages 清空', e.doc.images.length === 0);
  e.undo();
  ok('clearImages 可撤销', e.doc.images.length === 1);

  const json = e.toJSON();
  const b = new SketchEngine({ width: 100, height: 100 });
  b.loadJSON(json);
  ok('loadJSON 恢复图片且画布尺寸随之恢复', b.doc.images.length === 1 && b.width === 400 && b.height === 300);
  await e.renderPNG('out/_img-orig.png');
  await b.renderPNG('out/_img-replay.png');
  ok('图片回放渲染一致', fs.readFileSync('out/_img-orig.png').equals(fs.readFileSync('out/_img-replay.png')));

  const c = new SketchEngine({ width: 400, height: 300 });
  c.newCanvas({ width: 300, height: 200 });
  ok('新建画布会清空图片', c.doc.images.length === 0);
}

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

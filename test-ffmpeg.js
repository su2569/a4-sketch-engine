// test-ffmpeg.js — 未知格式图片经本地 ffmpeg 转 PNG 后再插入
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

console.log('\n[F1] ffmpeg 探测');
ok('本地 ffmpeg 可用', SketchEngine.ffmpegAvailable() === true);

console.log('\n[F2] 未知格式经 ffmpeg 转 PNG');
for (const [file, expect] of [['gen.webp', 'red'], ['anim.gif', 'gif'], ['gen.bmp', 'green'], ['gen.tiff', 'blue']]) {
  const e = new SketchEngine({ width: 400, height: 300 });
  let rec = null, err = '';
  try {
    rec = e.addImage({ path: `${A}/${file}`, center: { x: 200, y: 150 }, leftTop: { x: 150, y: 120 }, rightBottom: { x: 250, y: 180 } });
  } catch (ex) { err = ex.message; }
  ok(`${file} 可插入`, !!rec, err);
  if (rec) {
    ok(`  ${file} → format=png、convertedFrom=${rec.convertedFrom}`, rec.format === 'png' && !!rec.convertedFrom, JSON.stringify({ f: rec.format, c: rec.convertedFrom }));
    await e.renderPNG(`out/_ff-${file}.png`);
    const p = await read(`out/_ff-${file}.png`);
    const v = p.at(200, 150);
    const painted = !(v[0] === 255 && v[1] === 255 && v[2] === 255);
    ok(`  ${file} 渲染出像素（中心 ${v.slice(0, 3).join(',')}）`, painted, `${v}`);
  }
}

console.log('\n[F2.5] ffmpeg 转换保留透明通道');
{
  for (const f of ['alpha.webp', 'alpha-transparent.gif']) {
    const e = new SketchEngine({ width: 300, height: 200 });
    // 底下铺一条绿线，透明洞处应透出绿色
    e.addStroke({ shape: 'line', points: [{ x: 60, y: 100 }, { x: 240, y: 100 }], width: [20, 20], alpha: [1, 1], color: '#00aa00' });
    const rec = e.addImage({ path: `${A}/${f}`, center: { x: 150, y: 100 }, leftTop: { x: 100, y: 50 }, rightBottom: { x: 200, y: 150 } });
    ok(`${f} 转换成功`, !!rec, JSON.stringify(rec && { c: rec.convertedFrom }));
    await e.renderPNG(`out/_ff-alpha-${f}.png`);
    const p = await read(`out/_ff-alpha-${f}.png`);
    const hole = p.at(150, 100);
    ok(`  ${f}：透明洞透出下层绿色（alpha 保留）`, hole[1] > 140 && hole[0] < 80, `${hole}`);
    const solid = p.at(110, 60);
    ok(`  ${f}：不透明区仍是红色`, solid[0] > 200 && solid[1] < 60, `${solid}`);
  }
}

console.log('\n[F3] 转换缓存与回放');
{
  const e = new SketchEngine({ width: 400, height: 300 });
  const rec = e.addImage({ path: `${A}/gen.webp`, center: { x: 200, y: 150 } });
  ok('renderPath 指向临时 PNG 且存在', fs.existsSync(rec.renderPath) && rec.renderPath !== `${A}/gen.webp`, `${rec.renderPath}`);
  ok('原 path 保持不变（序列化仍指原文件）', rec.path === `${A}/gen.webp`);
  const json = e.toJSON();
  ok('JSON 含 renderPath/convertedFrom', /"renderPath"/.test(json) && /"convertedFrom"/.test(json));
  const b = new SketchEngine({ width: 400, height: 300 });
  b.loadJSON(json);
  await e.renderPNG('out/_ff-orig.png');
  await b.renderPNG('out/_ff-replay.png');
  ok('回放渲染一致', fs.readFileSync('out/_ff-orig.png').equals(fs.readFileSync('out/_ff-replay.png')));
  // 临时 PNG 被清掉后能自动重转
  fs.unlinkSync(rec.renderPath);
  const c = new SketchEngine({ width: 400, height: 300 });
  c.loadJSON(json);
  c.render();
  const p = await read(await c.renderPNG('out/_ff-rebuild.png'));
  ok('临时 PNG 丢失后自动重新转换', !(p.at(200, 150)[0] === 255 && p.at(200, 150)[1] === 255));
}

console.log('\n[F4] 失败路径');
{
  const e = new SketchEngine({ width: 400, height: 300 });
  let err = '';
  try { e.addImage({ path: `${A}/fake.png`, center: { x: 200, y: 150 } }); } catch (ex) { err = ex.message; }
  ok('坏文件：ffmpeg 也救不了 → 明确报错', /GIF|ffmpeg/.test(err), err);

  const prev = SketchEngine._ffmpegOk;
  SketchEngine._ffmpegOk = false;
  let err2 = '';
  try { e.addImage({ path: `${A}/gen.webp`, center: { x: 200, y: 150 } }); } catch (ex) { err2 = ex.message; }
  SketchEngine._ffmpegOk = prev;
  ok('ffmpeg 不可用时给出提示', /无 ffmpeg/.test(err2), err2);
}
console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

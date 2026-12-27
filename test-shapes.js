// test-shapes.js — 精确填充 / 渐变 / 剪切图层 三项缺陷的量化验证
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };

async function pixels(file, W, H) {
  const img = await loadImage(fs.readFileSync(file));
  const c = createCanvas(W, H); const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, W, H).data;
}
const px = (d, W, x, y) => { const i = (y * W + x) * 4; return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] }; };

/* ============ 1. 精确闭合路径填充 ============ */
console.log('\n[1] 精确闭合路径填充（裙摆/发片/衣领类不规则区域）');
{
  const W = 300, H = 300;
  const e = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  // 10 角星（凹多边形）：外接R=100 内r=30，理论面积约 9.8%，凸包约 70%
  const star = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 30 : 100;
    const a = (i / 10) * 2 * Math.PI - Math.PI / 2;
    star.push({ x: 150 + r * Math.cos(a), y: 150 + r * Math.sin(a) });
  }
  e.addShape({ id: 'star', points: star, smooth: false, fill: '#000000', z: 1 });
  await e.renderPNG('out/_sh-star.png');
  const d = await pixels('out/_sh-star.png', W, H);
  let ink = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 128) ink++;
  const ratio = ink / (W * H) * 100;
  ok('凹多边形精确填充（面积远小于凸包）', ratio < 20, `墨点占比 ${ratio.toFixed(1)}%`);
  ok('星形中心被填充', px(d, W, 150, 150).r < 100);

  // evenodd 内孔：外方 + 内方孔洞
  const e2 = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  e2.addShape({
    id: 'ring', smooth: false,
    points: [{ x: 50, y: 50 }, { x: 250, y: 50 }, { x: 250, y: 250 }, { x: 50, y: 250 }],
    holes: [[{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }]],
    fill: '#000000', z: 1,
  });
  await e2.renderPNG('out/_sh-ring.png');
  const d2 = await pixels('out/_sh-ring.png', W, H);
  ok('内孔被挖空（evenodd）', px(d2, W, 150, 75).r < 100 && px(d2, W, 150, 150).r > 200,
    `环上=${px(d2, W, 150, 75).r} 孔中=${px(d2, W, 150, 150).r}`);

  // 曲线闭合（catmull）：顶点平滑过渡
  const e3 = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  e3.addShape({ id: 'blob', points: [{ x: 80, y: 150 }, { x: 150, y: 60 }, { x: 220, y: 150 }, { x: 150, y: 240 }], smooth: 'catmull', fill: '#000', z: 1 });
  await e3.renderPNG('out/_sh-blob.png');
  ok('catmull 平滑闭合形状可填充', fs.existsSync('out/_sh-blob.png'));
}

/* ============ 2. 颜色渐变 + 赛璐璐叠加 ============ */
console.log('\n[2] 线性/径向渐变 + 多层叠加（赛璐璐明暗）');
{
  const W = 300, H = 200;
  const e = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  // 线性渐变：蓝 → 紫（模仿头发）
  e.addShape({
    id: 'hair', smooth: false,
    points: [{ x: 30, y: 30 }, { x: 270, y: 30 }, { x: 270, y: 170 }, { x: 30, y: 170 }],
    fill: { type: 'linear', from: { x: 30, y: 100 }, to: { x: 270, y: 100 }, stops: [[0, '#2563eb'], [1, '#a855f7']] },
    z: 1,
  });
  await e.renderPNG('out/_sh-grad.png');
  const d = await pixels('out/_sh-grad.png', W, H);
  const left = px(d, W, 50, 100), right = px(d, W, 250, 100);
  ok('线性渐变：左蓝右紫', left.b > left.r && right.r > left.r + 40,
    `左 rgb(${left.r},${left.g},${left.b}) 右 rgb(${right.r},${right.g},${right.b})`);

  // 径向渐变
  const e2 = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  e2.addShape({
    id: 'radial', smooth: false,
    points: [{ x: 30, y: 20 }, { x: 270, y: 20 }, { x: 270, y: 180 }, { x: 30, y: 180 }],
    fill: { type: 'radial', from: { x: 150, y: 100 }, to: { x: 150, y: 100 }, r0: 0, r1: 120, stops: [[0, '#ffff00'], [1, '#000000']] },
    z: 1,
  });
  await e2.renderPNG('out/_sh-radial.png');
  const d2 = await pixels('out/_sh-radial.png', W, H);
  const c = px(d2, W, 150, 100), edge = px(d2, W, 150, 30);
  ok('径向渐变：中心亮、边缘暗', c.r > edge.r + 80, `中心 r=${c.r} 边缘 r=${edge.r}`);

  // 赛璐璐：底色 + 半透明暗部叠加
  const e3 = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  e3.addShape({ id: 'base', smooth: false, points: [{ x: 30, y: 30 }, { x: 270, y: 30 }, { x: 270, y: 170 }, { x: 30, y: 170 }], fill: '#93c5fd', z: 1 });
  e3.addShape({ id: 'shade', smooth: false, points: [{ x: 30, y: 100 }, { x: 270, y: 100 }, { x: 270, y: 170 }, { x: 30, y: 170 }], fill: '#1e3a8a', fillAlpha: 0.5, z: 2 });
  await e3.renderPNG('out/_sh-cel.png');
  const d3 = await pixels('out/_sh-cel.png', W, H);
  const upper = px(d3, W, 150, 60), lower = px(d3, W, 150, 140);
  ok('赛璐璐叠加：下半部更深', lower.r < upper.r - 40 && lower.b < upper.b - 40,
    `上 rgb(${upper.r},${upper.g},${upper.b}) 下 rgb(${lower.r},${lower.g},${lower.b})`);
}

/* ============ 3. 剪切(clip)与图层(z-order) ============ */
console.log('\n[3] 剪切(clip)与图层顺序(z-order)');
{
  const W = 300, H = 300;
  const e = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  // 身体形状
  e.addShape({ id: 'body', smooth: false, points: [{ x: 80, y: 150 }, { x: 220, y: 150 }, { x: 220, y: 260 }, { x: 80, y: 260 }], fill: '#fbbf24', z: 1 });
  // 覆盖全屏的高光，但 clipTo='body' → 只能画在身体内
  e.addShape({
    id: 'shine', smooth: false,
    points: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 }],
    fill: '#ffffff', fillAlpha: 0.95, clipTo: 'body', z: 2,
  });
  await e.renderPNG('out/_sh-clip.png');
  const d = await pixels('out/_sh-clip.png', W, H);
  ok('clip 内：身体被高光覆盖变白', px(d, W, 150, 200).r > 240, `身体内 r=${px(d, W, 150, 200).r}`);
  ok('clip 外：背景不受高光影响', px(d, W, 150, 50).r > 240 && px(d, W, 30, 200).r > 240,
    `背景=${px(d, W, 150, 50).r}`);
  // 用一块明显非白的背景验证 clip 外没被刷白
  const e2 = new SketchEngine({ width: W, height: H, background: '#ff0000' });
  e2.addShape({ id: 'body', smooth: false, points: [{ x: 80, y: 150 }, { x: 220, y: 150 }, { x: 220, y: 260 }, { x: 80, y: 260 }], fill: '#00ff00', z: 1 });
  e2.addShape({ id: 'shine', smooth: false, points: [{ x: 0, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 300 }, { x: 0, y: 300 }], fill: '#0000ff', clipTo: 'body', z: 2 });
  await e2.renderPNG('out/_sh-clip2.png');
  const d2 = await pixels('out/_sh-clip2.png', W, H);
  ok('clip 严格限制：外部保持红底', px(d2, W, 150, 50).r > 200 && px(d2, W, 150, 50).b < 50,
    `外部 rgb=${px(d2, W, 150, 50).r},${px(d2, W, 150, 50).b}`);
  ok('clip 内部被蓝覆盖', px(d2, W, 150, 200).b > 200, `内部 b=${px(d2, W, 150, 200).b}`);

  // z-order：即使添加顺序颠倒，高 z 仍在上面
  const e3 = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  e3.addShape({ id: 'front', smooth: false, points: [{ x: 60, y: 60 }, { x: 240, y: 60 }, { x: 240, y: 240 }, { x: 60, y: 240 }], fill: '#0000ff', z: 10 });
  e3.addShape({ id: 'back', smooth: false, points: [{ x: 60, y: 60 }, { x: 240, y: 60 }, { x: 240, y: 240 }, { x: 60, y: 240 }], fill: '#ff0000', z: 1 });
  await e3.renderPNG('out/_sh-z.png');
  const d3 = await pixels('out/_sh-z.png', W, H);
  ok('z-order：高 z 形状盖住低 z（与添加顺序无关）', px(d3, W, 150, 150).b > 200 && px(d3, W, 150, 150).r < 50,
    `rgb=${px(d3, W, 150, 150).r},${px(d3, W, 150, 150).b}`);
}

/* ============ 4. 回放 ============ */
console.log('\n[4] JSON 回放一致');
{
  const e = new SketchEngine({ width: 200, height: 200, background: '#fff' });
  e.addShape({ id: 'a', points: [{ x: 20, y: 20 }, { x: 180, y: 20 }, { x: 100, y: 180 }], fill: { type: 'linear', from: { x: 20, y: 0 }, to: { x: 180, y: 0 }, stops: [[0, '#f00'], [1, '#00f']] }, clipTo: null, z: 3 });
  const json = e.toJSON();
  const e2 = new SketchEngine({ width: 200, height: 200, background: '#fff' });
  e2.loadJSON(json);
  ok('shapes 随 JSON 回放', e2.doc.shapes.length === 1 && e2.doc.shapes[0].z === 3 && isObj(e2.doc.shapes[0].fill));
  await e2.renderPNG('out/_sh-replay.png');
  ok('回放后可渲染', fs.existsSync('out/_sh-replay.png'));
}
function isObj(x) { return x && typeof x === 'object' && x.type === 'linear'; }

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

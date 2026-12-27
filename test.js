// test.js — 像素级断言，验证渲染管线与设计一致
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

async function readPNG(path) {
  const img = await loadImage(fs.readFileSync(path));
  const c = createCanvas(img.width, img.height);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, get: (px, py) => x.getImageData(px, py, 1, 1).data };
}

/* --- T1 A4 尺寸换算 --- */
console.log('\n[T1] A4 像素尺寸');
for (const [dpi, w, h] of [[72, 595, 842], [96, 794, 1123], [150, 1240, 1754], [300, 2480, 3508]]) {
  const e = new SketchEngine(dpi);
  ok(`dpi=${dpi} → ${w}×${h}`, e.width === w && e.height === h, `实际 ${e.width}×${e.height}`);
}

/* --- T2 最小可运行验证（文档附录） --- */
console.log('\n[T2] 文档附录最小验证');
const a = new SketchEngine(150);
a.addStroke({ shape: 'line', points: [{ x: 200, y: 400 }, { x: 1000, y: 400 }], width: [12, 2], alpha: [1, 0.3] });
a.autoDetectBlocks();
a.fillBlock('B1', '#dbeafe');
await a.renderPNG('out/t.png');
await a.save('out/t.json');
ok('t.png 已生成', fs.existsSync('out/t.png'));
ok('t.json 已生成', fs.existsSync('out/t.json'));
const doc2 = JSON.parse(fs.readFileSync('out/t.json', 'utf8'));
ok('JSON 含 1 笔迹 + 1 块', doc2.strokes.length === 1 && doc2.blocks.length === 1);
ok('JSON 含 0 橡皮', doc2.erasers.length === 0);

const t = await readPNG('out/t.png');
ok('画布 1240×1754', t.w === 1240 && t.h === 1754, `实际 ${t.w}×${t.h}`);
const corner = t.get(20, 20);
ok('纸面为白（坑一：不显式填白会是透明黑底）', corner[3] === 255 && corner[0] > 240 && corner[1] > 240 && corner[2] > 240, `RGBA=${[...corner]}`);
const inkStart = t.get(240, 400);
ok('起笔处有墨（深色）', inkStart[0] < 120 && inkStart[3] === 255, `RGBA=${[...inkStart]}`);
const inkEnd = t.get(980, 400);
ok('收笔处渐淡（非纯黑）', inkEnd[0] > inkStart[0], `start=${inkStart[0]} end=${inkEnd[0]}`);
const band = t.get(400, 406); // 线宽约 9.5 → 墨边 404，带边 408
ok('band 模式：紧贴笔迹外侧有色', band[2] > band[0] && band[3] === 255, `RGBA=${[...band]}`);

/* --- T3 填色压在笔迹下方 + band 模式的覆盖范围 --- */
console.log('\n[T3] 填色与笔迹的叠压关系');
const b = new SketchEngine(150);
b.addStroke({ id: 'x', shape: 'line', points: [{ x: 300, y: 600 }, { x: 900, y: 600 }], width: [16, 16], alpha: [1, 1], color: '#000000' });
b.autoDetectBlocks();
b.fillBlock('B1', '#ff0000', 1, 'band');
await b.renderPNG('out/t3-band.png');
const p3 = await readPNG('out/t3-band.png');
ok('线芯仍为黑（底色未糊住线稿）', (() => { const v = p3.get(600, 600); return v[0] < 60 && v[2] < 60; })(), `RGBA=${[...p3.get(600, 600)]}`);
ok('band：线外 11px 处有红（填色可见 → destination-over 生效）', (() => { const v = p3.get(600, 589); return v[0] > 180 && v[2] < 90; })(), `RGBA=${[...p3.get(600, 589)]}`);
const gap3 = p3.get(600, 570);
ok('band 已知局限：线外 30px（笔迹间空隙）填不到', gap3[0] > 250 && gap3[2] > 250, `RGBA=${[...gap3]}`);

/* --- T3b hull / bbox 模式：真正覆盖笔迹之间的区域 --- */
console.log('\n[T3b] 区域填充（凸包 / 包围盒）');
const b2 = new SketchEngine(150);
b2.addStroke({ id: 'top', shape: 'line', points: [{ x: 300, y: 400 }, { x: 900, y: 400 }], width: [6, 6], alpha: [1, 1] });
b2.addStroke({ id: 'bot', shape: 'line', points: [{ x: 300, y: 800 }, { x: 900, y: 800 }], width: [6, 6], alpha: [1, 1] });
b2.addStroke({ id: 'lft', shape: 'line', points: [{ x: 300, y: 400 }, { x: 300, y: 800 }], width: [6, 6], alpha: [1, 1] });
b2.addStroke({ id: 'rgt', shape: 'line', points: [{ x: 900, y: 400 }, { x: 900, y: 800 }], width: [6, 6], alpha: [1, 1] });
b2.autoDetectBlocks(10);
ok('四条边线合为一块', b2.doc.blocks.length === 1, `实际 ${b2.doc.blocks.length}`);
b2.fillBlock('B1', '#ff0000', 1, 'hull');
await b2.renderPNG('out/t3b-hull.png');
const ph = await readPNG('out/t3b-hull.png');
const inside = ph.get(600, 600);
ok('hull：笔迹围出的中心空隙被填上红', inside[0] > 180 && inside[2] < 90, `RGBA=${[...inside]}`);
ok('hull：线稿仍清晰', (() => { const v = ph.get(600, 400); return v[0] < 60; })(), `RGBA=${[...ph.get(600, 400)]}`);
const outside = ph.get(1050, 600);
ok('hull：块外仍是纸白（未溢出）', outside[0] > 250 && outside[2] > 250, `RGBA=${[...outside]}`);
b2.fillBlock('B1', '#0000ff', 1, 'bbox');
await b2.renderPNG('out/t3b-bbox.png');
const pb = await readPNG('out/t3b-bbox.png');
ok('bbox：填充满块包围盒', (() => { const v = pb.get(600, 600); return v[2] > 180 && v[0] < 90; })(), `RGBA=${[...pb.get(600, 600)]}`);

/* --- T4 橡皮 --- */
console.log('\n[T4] 橡皮擦除');
const c = new SketchEngine(150);
c.addStroke({ id: 'l', shape: 'line', points: [{ x: 200, y: 500 }, { x: 1000, y: 500 }], width: [30, 30], alpha: [1, 1], color: '#000000' });
c.addEraser({ id: 'er', from: { x: 600, y: 500 }, to: { x: 600, y: 500 }, radius: 40 });
await c.renderPNG('out/t4.png');
const p4 = await readPNG('out/t4.png');
const erased = p4.get(600, 500);
ok('橡皮中心为不透明白（离屏合成：擦穿墨层露纸白，非透明）', erased[3] === 255 && erased[0] > 250 && erased[1] > 250 && erased[2] > 250, `RGBA=${[...erased]}`);
ok('橡皮外仍为黑', p4.get(400, 500)[0] < 40, `RGBA=${[...p4.get(400, 500)]}`);

const c2 = new SketchEngine(150);
c2.addStroke({ shape: 'line', points: [{ x: 200, y: 500 }, { x: 1000, y: 500 }], width: [30, 30], alpha: [1, 1], color: '#000000' });
c2.addEraser({ from: { x: 500, y: 500 }, to: { x: 900, y: 500 }, radius: 40 });
await c2.renderPNG('out/t4b.png');
const p4b = await readPNG('out/t4b.png');
let gaps = 0;
for (let x = 505; x <= 895; x += 10) if (p4b.get(x, 500)[0] < 200) gaps++;
ok('位移橡皮无断点（圆+矩形并集连续）', gaps === 0, `断点数=${gaps}`);

const c3 = new SketchEngine(150);
c3.addStroke({ shape: 'line', points: [{ x: 200, y: 500 }, { x: 1000, y: 500 }], width: [30, 30], alpha: [1, 1], color: '#000000' });
c3.addEraser({ from: { x: 600, y: 500 }, to: { x: 600, y: 500 }, radius: 40, alpha: 0.35 });
await c3.renderPNG('out/t4c.png');
const p4c = await readPNG('out/t4c.png');
const soft = p4c.get(600, 500)[0];
ok('柔边橡皮（alpha=0.35）留灰不留白', soft > 60 && soft < 220, `灰度=${soft}`);

/* --- T5 四类形状 --- */
console.log('\n[T5] shape 采样');
const s5 = new SketchEngine(96);
s5.addStroke({ id: 'q', shape: 'quad', points: [{ x: 100, y: 300 }, { x: 300, y: 100 }, { x: 500, y: 300 }], width: [4, 4], alpha: [1, 1] });
s5.addStroke({ id: 'cu', shape: 'cubic', points: [{ x: 100, y: 600 }, { x: 250, y: 450 }, { x: 450, y: 750 }, { x: 600, y: 600 }], width: [4, 4], alpha: [1, 1] });
const lastFree = s5._sample([{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 2 }, { x: 30, y: 9 }], 'free', 1);
ok('free 样条 t=1 收在最后控制点（原稿少一段，已修正）', Math.abs(lastFree.x - 30) < 1e-6 && Math.abs(lastFree.y - 9) < 1e-6, `得到 ${lastFree.x},${lastFree.y}`);
const midFree = s5._sample([{ x: 0, y: 0 }, { x: 10, y: 5 }, { x: 20, y: 2 }, { x: 30, y: 9 }], 'free', 0.5);
ok('free 样条 t=0.5 落在中段', midFree.x > 10 && midFree.x < 20, `得到 ${midFree.x}`);
await s5.renderPNG('out/t5.png');
ok('quad/cubic 渲染无异常', fs.existsSync('out/t5.png'));

/* --- T6 撤销栈 --- */
console.log('\n[T6] 撤销栈');
const e6 = new SketchEngine(96);
for (let i = 0; i < 25; i++) e6.addStroke({ shape: 'line', points: [{ x: 50, y: 50 + i * 3 }, { x: 300, y: 50 + i * 3 }], width: [2, 2], alpha: [1, 1] });
ok('栈深封顶 maxHistory=20', e6.history.length === 20, `实际 ${e6.history.length}`);
ok('栈总体积 < 1MB', Buffer.byteLength(e6.history.join('')) < 1e6, `实际 ${Buffer.byteLength(e6.history.join(''))}B`);
e6.undo(5);
ok('undo(5) → 20 笔迹', e6.doc.strokes.length === 20, `实际 ${e6.doc.strokes.length}`);
e6.undo(100);
ok('超量 undo 停在最旧快照（第 6 步，5 笔迹）且不崩', e6.doc.strokes.length === 5, `实际 ${e6.doc.strokes.length}`);
ok('填色已纳入撤销栈（本轮需求，覆盖文档 §8 原语义）', (() => {
  const z = new SketchEngine(96);
  z.addStroke({ id: 'k', shape: 'line', points: [{ x: 10, y: 10 }, { x: 90, y: 90 }], width: [4, 4], alpha: [1, 1] });
  z.autoDetectBlocks();
  z.fillBlock('B1', '#dbeafe');
  const filled = z.doc.blocks[0].fill;
  z.undo();
  return filled === '#dbeafe' && z.doc.blocks[0].fill === null;
})());

/* --- T7 序列化 / 回放 --- */
console.log('\n[T7] 序列化与回放');
const src = new SketchEngine(96);
src.addStroke({ id: 'a1', shape: 'free', points: [{ x: 50, y: 50 }, { x: 150, y: 90 }, { x: 250, y: 40 }, { x: 350, y: 120 }, { x: 420, y: 80 }], width: [8, 2], alpha: [1, 0.4] });
src.addEraser({ from: { x: 200, y: 70 }, to: { x: 260, y: 70 }, radius: 12 });
src.autoDetectBlocks(20);
src.fillBlock('B1', '#fde68a', 0.5, 'hull');
const back = new SketchEngine(96);
back.loadJSON(src.toJSON());
ok('回放后笔迹/橡皮/块数量与填色一致',
  back.doc.strokes.length === src.doc.strokes.length &&
  back.doc.erasers.length === src.doc.erasers.length &&
  back.doc.blocks.length === src.doc.blocks.length &&
  back.doc.blocks[0].fill === '#fde68a' && back.doc.blocks[0].fillMode === 'hull');
await src.renderPNG('out/t7-src.png');
await back.renderPNG('out/t7-back.png');
ok('回放渲染结果与原图逐字节一致', fs.readFileSync('out/t7-src.png').equals(fs.readFileSync('out/t7-back.png')));

/* --- T8 分块容差 / 并查集传递性 / 辅助线 --- */
console.log('\n[T8] 分块');
const e8 = new SketchEngine(150);
const mk = (id, x0) => e8.addStroke({ id, shape: 'line', points: [{ x: x0, y: 200 }, { x: x0 + 200, y: 200 }], width: [4, 4], alpha: [1, 1] });
mk('A', 100); mk('B', 320); mk('C', 1000); // A/B 间隙 16px；C 远离
ok('tol=0 → 3 块', e8.autoDetectBlocks(0).length === 3, `实际 ${e8.doc.blocks.map((x) => x.strokeIds.join('+')).join('|')}`);
ok('tol=30 → A+B 合并，C 独立', e8.autoDetectBlocks(30).map((x) => x.strokeIds.join('+')).join('|') === 'A+B|C');
e8.addStroke({ id: 'D', shape: 'line', points: [{ x: 520, y: 200 }, { x: 700, y: 200 }], width: [4, 4], alpha: [1, 1] });
ok('并查集传递性：A-B-C(=D) 串成一块', e8.autoDetectBlocks(30)[0].strokeIds.join('+') === 'A+B+D');
e8.addStroke({ id: 'LONG', shape: 'line', points: [{ x: 0, y: 0 }, { x: 1240, y: 1754 }], width: [2, 2], alpha: [1, 1] });
ok('长线吞并整页（文档已知局限复现）', e8.autoDetectBlocks(30).length === 1, `实际 ${e8.doc.blocks.length}`);
e8.doc.strokes.find((s) => s.id === 'LONG').assist = true;
ok('assist 标记后长线不参与分块', e8.autoDetectBlocks(30).length === 2, `实际 ${e8.doc.blocks.length}`);
ok('块 bbox 已记录', e8.doc.blocks.every((x) => x.bbox && isFinite(x.bbox.minX)));

/* --- T9 笔压 --- */
console.log('\n[T9] 笔压驱动线宽');
const e9 = new SketchEngine(150);
e9.addStroke({ id: 'p', shape: 'line', points: [{ x: 200, y: 800 }, { x: 900, y: 800 }], width: [40, 40], pressures: [1, 0.2], alpha: [1, 1], color: '#000000' });
await e9.renderPNG('out/t9.png');
const p9 = await readPNG('out/t9.png');
const inkSpan = (x) => { let n = 0; for (let y = 700; y <= 900; y++) if (p9.get(x, y)[0] < 128) n++; return n; };
const wS = inkSpan(230), wE = inkSpan(870);
ok(`收笔端比起笔端细（${wS}px → ${wE}px）`, wE < wS - 10);

/* --- T10 纸纹 --- */
console.log('\n[T10] 纸纹叠加');
const e10 = new SketchEngine(96);
e10.addStroke({ shape: 'line', points: [{ x: 50, y: 200 }, { x: 700, y: 200 }], width: [6, 6], alpha: [1, 1] });
await e10.renderPNG('out/t10-plain.png');
e10.setPaperTexture({ alpha: 0.25, seed: 42 });
await e10.renderPNG('out/t10-paper.png');
const pp = await readPNG('out/t10-paper.png');
const uniq = new Set();
for (let x = 20; x < 700; x += 7) for (let y = 20; y < 150; y += 7) uniq.add(pp.get(x, y).join(','));
ok('纸纹使白底产生灰度噪点（非纯白且有色差）', uniq.size > 3, `不同像素值 ${uniq.size} 种`);
const pl = await readPNG('out/t10-plain.png');
ok('未开纸纹时白底纯白', pl.get(20, 20)[0] === 255 && pl.get(20, 20)[2] === 255);
ok('线稿边缘未被纸纹污染（线芯仍深）', pp.get(400, 200)[0] < 90, `RGBA=${[...pp.get(400, 200)]}`);

/* --- T11 命中测试 --- */
console.log('\n[T11] 块命中测试');
const e11 = new SketchEngine(150);
e11.addStroke({ shape: 'quad', points: [{ x: 200, y: 300 }, { x: 350, y: 150 }, { x: 500, y: 300 }], width: [6, 6], alpha: [1, 1] });
e11.addStroke({ shape: 'quad', points: [{ x: 200, y: 300 }, { x: 350, y: 450 }, { x: 500, y: 300 }], width: [6, 6], alpha: [1, 1] });
e11.addStroke({ shape: 'line', points: [{ x: 900, y: 1200 }, { x: 1000, y: 1200 }], width: [6, 6], alpha: [1, 1] });
e11.autoDetectBlocks(20);
ok('叶形区域内部命中 B1', e11.hitTest(350, 300) === 'B1', `得到 ${e11.hitTest(350, 300)}`);
ok('远离笔迹处返回 null', e11.hitTest(60, 60) === null, `得到 ${e11.hitTest(60, 60)}`);
ok('第二条笔迹所在块可命中', e11.hitTest(950, 1200) === 'B2', `得到 ${e11.hitTest(950, 1200)}`);

/* --- T12 300 DPI 性能 / 内存 --- */
console.log('\n[T12] 300 DPI 全链路');
const big = new SketchEngine(300);
let t0 = Date.now();
for (let i = 0; i < 200; i++) {
  big.addStroke({
    shape: 'cubic', color: '#2b2b2b',
    points: Array.from({ length: 4 }, (_, k) => ({ x: 300 + k * 500 + (i % 7) * 20, y: 600 + ((i * 53) % 2200) + k * 30 })),
    width: [12, 2], alpha: [1, 0.35],
  });
}
const tAdd = Date.now() - t0;
t0 = Date.now(); big.autoDetectBlocks(30); const tBlock = Date.now() - t0;
t0 = Date.now(); await big.renderPNG('out/t12-300dpi.png'); const tRender = Date.now() - t0;
t0 = Date.now(); big.undo(1); const tUndo = Date.now() - t0;
console.log(`  200 笔迹：add=${tAdd}ms 分块=${tBlock}ms 渲染+编码=${tRender}ms 撤销重绘=${tUndo}ms`);
console.log(`  RGBA 位图 ${(2480 * 3508 * 4 / 1048576).toFixed(1)}MB（含离屏墨层约 ×2）；PNG ${(fs.statSync('out/t12-300dpi.png').size / 1048576).toFixed(2)}MB`);
ok('300 DPI 全链路 < 60s', tAdd + tBlock + tRender < 60000);
ok('撤销栈 JSON 快照 < 1MB', Buffer.byteLength(big.history.join('')) < 1e6, `${Buffer.byteLength(big.history.join(''))}B`);
ok('undo 重绘延迟 < 500ms（文档称几十毫秒量级）', tUndo < 500, `${tUndo}ms`);

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

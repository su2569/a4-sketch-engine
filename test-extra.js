// test-extra.js — 新增能力的像素级断言
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };
const { Path2D } = await import('@napi-rs/canvas');

async function read(path) {
  const img = await loadImage(fs.readFileSync(path));
  const c = createCanvas(img.width, img.height);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  return { w: img.width, h: img.height, at: (px, py) => { const i = (py * img.width + px) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; } };
}
const isWhite = (v) => v[0] > 250 && v[1] > 250 && v[2] > 250;
const isRed = (v) => v[0] > 150 && v[1] < 90 && v[2] < 90;
const isBlack = (v) => v[0] < 45 && v[1] < 45 && v[2] < 45;

/* 四条边线围成矩形：外缘 x 297..903, y 397..803（线宽 6，半宽 3） */
function box(dpi = 150) {
  const e = new SketchEngine(dpi);
  const seg = (id, points) => e.addStroke({ id, shape: 'line', points, width: [6, 6], alpha: [1, 1], color: '#000000' });
  seg('top', [{ x: 300, y: 400 }, { x: 900, y: 400 }]);
  seg('bot', [{ x: 300, y: 800 }, { x: 900, y: 800 }]);
  seg('lft', [{ x: 300, y: 400 }, { x: 300, y: 800 }]);
  seg('rgt', [{ x: 900, y: 400 }, { x: 900, y: 800 }]);
  e.autoDetectBlocks(10);
  return e;
}

console.log('\n[E1] 凸包填色不再越出线稿');
const e1 = box();
e1.fillBlock('B1', '#ff0000', 1, 'hull');
await e1.renderPNG('out/e1-pad0.png');
const p1 = await read('out/e1-pad0.png');
ok('中心空隙被填满红', isRed(p1.at(600, 600)), `${p1.at(600, 600)}`);
ok('线外侧 2px（x=295）仍是纸白 → 不越线', isWhite(p1.at(295, 600)), `${p1.at(295, 600)}`);
ok('线外缘处无红色溢出', isWhite(p1.at(298, 600)) || isBlack(p1.at(298, 600)), `${p1.at(298, 600)}`);
// 复现旧缺陷：显式外扩 8px
const e1b = box();
e1b.fillBlock('B1', '#ff0000', 1, 'hull', { pad: 8 });
await e1b.renderPNG('out/e1-pad8.png');
const p1b = await read('out/e1-pad8.png');
ok('pad=8 时会越线（旧行为可复现，说明 pad 参数生效）', isRed(p1b.at(295, 600)), `${p1b.at(295, 600)}`);
// 内缩到线内侧
const e1c = box();
e1c.fillBlock('B1', '#ff0000', 1, 'hull', { pad: -4 });
await e1c.renderPNG('out/e1-padneg.png');
const p1c = await read('out/e1-padneg.png');
ok('pad=-4 内缩：中心仍红、线边不溢出', isRed(p1c.at(600, 600)) && isWhite(p1c.at(295, 600)));

console.log('\n[E2] 按编号改线色 / 隐藏 / 恢复 / 删除');
const e2 = box();
e2.fillBlock('B1', '#ff0000', 0.6, 'hull');
ok('listIds 返回笔迹与块编号', e2.listIds().strokes.join(',') === 'top,bot,lft,rgt' && e2.listIds().blocks.length === 1);
const ch = e2.recolorStrokes(['top', 'rgt'], '#0000ff');
await e2.renderPNG('out/e2-recolor.png');
const p2 = await read('out/e2-recolor.png');
ok('多条线一起改色（返回命中的编号）', ch.join(',') === 'top,rgt', `${ch}`);
ok('顶线变蓝', p2.at(600, 400)[2] > 150 && p2.at(600, 400)[0] < 90, `${p2.at(600, 400)}`);
ok('右线变蓝', p2.at(900, 600)[2] > 150, `${p2.at(900, 600)}`);
ok('未选中的左线仍为黑', isBlack(p2.at(300, 600)), `${p2.at(300, 600)}`);
// 块编号自动展开
const ch2 = e2.recolorStrokes('B1', '#00aa00');
const p2b = await read(await e2.renderPNG('out/e2-block.png'));
ok('给块编号即展开为块内全部线', ch2.length === 4, `${ch2}`);
const p2c = await read('out/e2-block.png');
ok('四条线全变绿', p2c.at(600, 400)[1] > 120 && p2c.at(300, 600)[1] > 120, `${p2c.at(600, 400)}`);
// 隐藏
void p2b;
const e2h = box();
e2h.fillBlock('B1', '#ff0000', 1, 'hull');
e2h.hideStrokes(['lft', 'rgt']);
const p2h = await read(await e2h.renderPNG('out/e2-hide.png'));
ok('隐藏后竖线位置变白（线被替换掉）', isWhite(p2h.at(300, 600)), `${p2h.at(300, 600)}`);
ok('横线不受影响仍为黑', isBlack(p2h.at(600, 400)), `${p2h.at(600, 400)}`);
e2h.restoreStrokes(['lft', 'rgt']);
const p2r = await read(await e2h.renderPNG('out/e2-restore.png'));
ok('restore 可还原原色', isBlack(p2r.at(300, 600)), `${p2r.at(300, 600)}`);
// 删除 + 撤销
const e2d = box();
const removed = e2d.removeStrokes('top');
ok('removeStrokes 删掉 1 条', removed === 1 && e2d.doc.strokes.length === 3);
e2d.undo();
ok('删除可撤销', e2d.doc.strokes.length === 4);

console.log('\n[E3] 透明线框图层');
const e3 = box();
e3.fillBlock('B1', '#dbeafe', 0.9, 'hull');
e3.addOverlay({ id: 'plan1', blockId: 'B1', color: '#ef4444', alpha: 0.6, width: 6, outline: 'hull' });
const p3 = await read(await e3.renderPNG('out/e3-overlay.png'));
ok('线框覆盖在黑线之上（顶线中点偏红）', p3.at(600, 400)[0] > 140 && p3.at(600, 400)[2] < 120, `${p3.at(600, 400)}`);
ok('线框是半透明（未完全不透红）', p3.at(600, 400)[0] < 240, `${p3.at(600, 400)}`);
ok('色块内部未被线框填充（中心仍是蓝底）', p3.at(600, 600)[2] > p3.at(600, 600)[0], `${p3.at(600, 600)}`);
// 虚线
const e3d = box();
e3d.addOverlay({ id: 'dash', blockId: 'B1', outline: 'bbox', dash: [30, 30], width: 8, color: '#ff0000', alpha: 1 });
const p3d = await read(await e3d.renderPNG('out/e3-dash.png'));
// 块包围盒含 pad(=5)，bbox 外框在 x 295..905 / y 395..805，顶边取 y=395
let on = 0, off = 0;
for (let x = 320; x <= 880; x += 10) (isRed(p3d.at(x, 395)) ? on++ : off++);
ok('虚线 dash 生效（沿线有实有空）', on > 5 && off > 5, `实=${on} 空=${off}`);
// bbox 外框
const e3b = box();
e3b.addOverlay({ id: 'bb', blockId: 'B1', outline: 'bbox', color: '#0000ff', alpha: 1, width: 6 });
const p3b = await read(await e3b.renderPNG('out/e3-bbox.png'));
ok('bbox 轮廓贴合块包围盒（左边竖线 x=295 变蓝）', p3b.at(295, 600)[2] > 150, `${p3b.at(295, 600)}`);
ok('bbox 顶边 y=395 变蓝', p3b.at(600, 395)[2] > 150, `${p3b.at(600, 395)}`);
// 自由路径线框
const e3f = new SketchEngine(150);
e3f.addStroke({ shape: 'line', points: [{ x: 200, y: 500 }, { x: 800, y: 500 }], width: [8, 8], alpha: [1, 1] });
e3f.addOverlay({ id: 'path', points: [{ x: 150, y: 300 }, { x: 450, y: 200 }, { x: 900, y: 320 }], shape: 'free', color: '#ef4444', alpha: 0.8, width: 6 });
const p3f = await read(await e3f.renderPNG('out/e3-path.png'));
let redCols = 0;
for (let x = 160; x <= 890; x += 5) {
  let hit = false;
  for (let y = 180; y <= 340; y++) { const v = p3f.at(x, y); if (v[0] > 170 && v[1] < 110 && v[2] < 110) { hit = true; break; } }
  if (hit) redCols++;
}
ok('可叠加自由路径规划线（沿路径多点命中红色）', redCols >= 100, `命中列=${redCols}`);
// 删除 / 清除 / 序列化
ok('removeOverlay 生效', e3.removeOverlay('plan1') === 1 && e3.doc.overlays.length === 0);
e3.addOverlay({ id: 'x1', blockId: 'B1' });
e3.addOverlay({ id: 'x2', blockId: 'B1', outline: 'bbox' });
ok('clearOverlays 清空 2 层', e3.clearOverlays() === 2 && e3.doc.overlays.length === 0);
e3.addOverlay({ id: 'keep', blockId: 'B1', color: '#16a34a', alpha: 0.5, dash: [12, 8] });
const e3r = new SketchEngine(150);
e3r.loadJSON(e3.toJSON());
const p3r = await read(await e3r.renderPNG('out/e3-replay.png'));
const p3o = await read(await e3.renderPNG('out/e3-orig.png'));
ok('线框随 JSON 回放且渲染一致', fs.readFileSync('out/e3-replay.png').equals(fs.readFileSync('out/e3-orig.png')));
void p3r; void p3o;
ok('线框可撤销', (() => { const n = e3.doc.overlays.length; e3.undo(); return e3.doc.overlays.length === n - 1; })());

console.log('\n[E5] 色块填色可撤销');
const e5 = box();
e5.fillBlock('B1', '#ff0000', 1, 'hull');
let p5 = await read(await e5.renderPNG('out/e5-red.png'));
ok('第一次填色生效', isRed(p5.at(600, 600)), `${p5.at(600, 600)}`);
e5.fillBlock('B1', '#0000ff', 1, 'hull');
p5 = await read(await e5.renderPNG('out/e5-blue.png'));
ok('改色生效', p5.at(600, 600)[2] > 150 && p5.at(600, 600)[0] < 90, `${p5.at(600, 600)}`);
e5.undo();
p5 = await read(await e5.renderPNG('out/e5-undo1.png'));
ok('undo() 回退到红色（填色已纳入撤销栈）', isRed(p5.at(600, 600)), `${p5.at(600, 600)}`);
const st = e5.undoFill('B1');
p5 = await read(await e5.renderPNG('out/e5-undofill.png'));
ok('undoFill(单块回退) 回到未填色', st && st.fill === null && isWhite(p5.at(600, 600)), `${p5.at(600, 600)} / ${JSON.stringify(st)}`);
ok('线稿不受填色回退影响', isBlack(p5.at(600, 400)), `${p5.at(600, 400)}`);
// 多块独立回退
const e5m = new SketchEngine(150);
e5m.addStroke({ id: 'a', shape: 'line', points: [{ x: 200, y: 300 }, { x: 600, y: 300 }], width: [8, 8], alpha: [1, 1] });
e5m.addStroke({ id: 'b', shape: 'line', points: [{ x: 200, y: 900 }, { x: 600, y: 900 }], width: [8, 8], alpha: [1, 1] });
e5m.autoDetectBlocks(10);
e5m.fillBlock('B1', '#ff0000', 1, 'bbox'); e5m.fillBlock('B2', '#ff0000', 1, 'bbox');
const p5m = await read(await e5m.renderPNG('out/e5-two.png'));
ok('两块都已填色', isRed(p5m.at(400, 295)) && isRed(p5m.at(400, 895)), `${p5m.at(400, 295)}|${p5m.at(400, 895)}`);
e5m.undoFill('B2');
const p5n = await read(await e5m.renderPNG('out/e5-two-undo.png'));
ok('undoFill 只回退指定块，另一块保持填色', isRed(p5n.at(400, 295)) && isWhite(p5n.at(400, 895)), `${p5n.at(400, 295)}|${p5n.at(400, 895)}`);
// clearFills
const cleared = e5m.clearFills();
const p5c = await read(await e5m.renderPNG('out/e5-clear.png'));
ok('clearFills 清空剩余填色', cleared === 1 && isWhite(p5c.at(400, 295)), `${p5c.at(400, 295)}`);
e5m.undo();
const p5d = await read(await e5m.renderPNG('out/e5-clear-undo.png'));
ok('clearFills 之后 undo 找回填色', isRed(p5d.at(400, 295)), `${p5d.at(400, 295)}`);
// opts.history=false 不入栈
const e5h = box();
const depth = e5h.history.length;
e5h.fillBlock('B1', '#ff0000', 1, 'hull', { history: false });
ok('opts.history=false 时不占撤销栈', e5h.history.length === depth, `${depth} → ${e5h.history.length}`);
// 填色轨迹长度上限
const e5t = box();
for (let i = 0; i < 20; i++) e5t.fillBlock('B1', i % 2 ? '#ff0000' : '#00ff00', 1, 'hull');
ok('单块填色轨迹封顶 12 步', e5t.doc.blocks[0].fillTrail.length === 12, `${e5t.doc.blocks[0].fillTrail.length}`);

console.log('\n[E4] pi 等新模式可渲染且默认模式不变');
const e4 = new SketchEngine(150);
for (const [i, m] of ['segment', 'pi', 'stamp', 'ribbon', 'chain', 'sketchy', 'spline'].entries()) {
  e4.addStroke({
    id: `m${m}`, shape: 'cubic', mode: m,
    points: [{ x: 120, y: 200 + i * 220 }, { x: 400, y: 120 + i * 220 }, { x: 700, y: 300 + i * 220 }, { x: 1000, y: 180 + i * 220 }],
    width: [18, 5], alpha: [1, 1], segments: 32,
  });
}
await e4.renderPNG('out/e4-modes.png');
const p4 = await read('out/e4-modes.png');
let inked = 0;
for (let i = 0; i < 7; i++) {
  for (let x = 150; x <= 980; x += 40) {
    if (!isWhite(p4.at(x, 200 + i * 220))) { inked++; break; }
  }
}
ok('7 种模式都画出了笔迹', inked === 7, `有墨的行数=${inked}`);
ok('未传 mode 时仍是文档原样的 segment', (() => { const z = new SketchEngine(96); z.addStroke({ shape: 'line', points: [{ x: 10, y: 10 }, { x: 90, y: 10 }], width: [4, 4], alpha: [1, 1] }); return z.doc.strokes[0].mode === undefined && z.defaultStrokeMode === 'segment'; })());
// pi 间距可调
const e4p = new SketchEngine(150);
e4p.addStroke({ shape: 'line', points: [{ x: 200, y: 400 }, { x: 900, y: 400 }], width: [20, 20], alpha: [1, 1], mode: 'pi', spacing: 40 });
await e4p.renderPNG('out/e4-pi-sparse.png');
const ps = await read('out/e4-pi-sparse.png');
let gaps = 0;
for (let x = 220; x <= 880; x += 4) if (isWhite(ps.at(x, 400))) gaps++;
ok('pi 大间距(40)时中心线出现断点 → 证明 spacing 真在控制点距', gaps > 0, `断点数=${gaps}`);
const e4q = new SketchEngine(150);
e4q.addStroke({ shape: 'line', points: [{ x: 200, y: 400 }, { x: 900, y: 400 }], width: [20, 20], alpha: [1, 1], mode: 'pi', spacing: 3 });
await e4q.renderPNG('out/e4-pi-dense.png');
const pd = await read('out/e4-pi-dense.png');
let gaps2 = 0;
for (let x = 220; x <= 880; x += 4) if (isWhite(pd.at(x, 400))) gaps2++;
ok('pi 密间距(3)时中心线连续无断点', gaps2 === 0, `断点数=${gaps2}`);
let edgeBumps = 0;
for (let x = 220; x <= 880; x += 4) if (!isWhite(ps.at(x, 400 - 13))) edgeBumps++;
console.log(`  稀疏 pi 的边缘起伏采样点 ${edgeBumps}（spacing=40 时圆点轮廓可见，属预期）`);

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

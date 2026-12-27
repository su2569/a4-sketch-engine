// demo.js — 复现文档第八节使用示例，并追加一份完整素描演示
import fs from 'fs';
import { SketchEngine } from './sketch-engine.js';

/* ===== 1. 文档 §8 原样示例（300 DPI） ===== */
const app = new SketchEngine(300);

app.addStroke({
  id: 's1', shape: 'cubic',
  points: [{ x: 400, y: 800 }, { x: 900, y: 700 }, { x: 1500, y: 900 }, { x: 2000, y: 800 }],
  width: [10, 2], alpha: [1, 0.3],
});
app.addStroke({
  id: 's2', shape: 'line',
  points: [{ x: 400, y: 1000 }, { x: 2000, y: 1000 }],
  width: [6, 6], alpha: [1, 1],
});
app.addStroke({
  id: 's3', shape: 'quad',
  points: [{ x: 500, y: 1400 }, { x: 1200, y: 1200 }, { x: 1900, y: 1500 }],
  width: [8, 1], alpha: [1, 0.5], color: '#1a3a5c',
});
app.addStroke({
  id: 's4', shape: 'line',
  points: [{ x: 300, y: 2400 }, { x: 800, y: 2400 }],
  width: [4, 4], alpha: [1, 1],
});

const blocks = app.autoDetectBlocks(30);
console.log('[§8 示例] tolerance=30 分块结果：');
console.log(blocks.map((b) => `  ${b.id}: ${b.strokeIds.join(',')}`).join('\n'));

// 文档声称输出 B1:s1,s2 / B2:s3 / B3:s4；实际由包围盒间距决定，见控制台
const blocksWide = new SketchEngine(300);
for (const s of app.doc.strokes) blocksWide.addStroke(JSON.parse(JSON.stringify(s)));
const wide = blocksWide.autoDetectBlocks(200);
console.log('[§8 示例] tolerance=200 分块结果：');
console.log(wide.map((b) => `  ${b.id}: ${b.strokeIds.join(',')}`).join('\n'));

app.fillBlock('B1', '#dbeafe', 0.4);
app.fillBlock('B2', '#dcfce7', 0.35);
app.addEraser({ from: { x: 1000, y: 1000 }, to: { x: 1400, y: 1000 }, radius: 40 });
console.log('[§8 示例] 橡皮前笔迹数 =', app.doc.strokes.length, '；undo(2) 后 =', (() => {
  app.undo(2);
  return app.doc.strokes.length;
})());

await app.renderPNG('out/demo-doc-example.png');
await app.save('out/demo-doc-example.json');

/* ===== 2. 完整素描：山景（free 样条 + 笔压 + 分块填色 + 橡皮 + 纸纹） ===== */
const sk = new SketchEngine(150); // 1240×1754，演示用

// 远山轮廓（free 样条）
sk.addStroke({
  id: 'ridge', shape: 'free', color: '#2f3b52',
  points: [
    { x: 90, y: 620 }, { x: 240, y: 500 }, { x: 380, y: 585 }, { x: 520, y: 430 },
    { x: 660, y: 560 }, { x: 800, y: 470 }, { x: 950, y: 600 }, { x: 1120, y: 520 },
  ],
  width: [9, 3], alpha: [1, 0.55], segments: 60,
});
// 近处地平线（带笔压：起笔重、收笔轻）
sk.addStroke({
  id: 'ground', shape: 'cubic', color: '#2b2b2b',
  points: [{ x: 70, y: 900 }, { x: 400, y: 860 }, { x: 800, y: 950 }, { x: 1170, y: 900 }],
  width: [12, 12], pressures: [1, 0.85, 0.5, 0.25], alpha: [1, 0.4], segments: 60,
});
// 太阳（四段 quad 近似圆）
const cx = 980, cy = 300, r = 90;
for (let q = 0; q < 4; q++) {
  const a0 = (Math.PI / 2) * q, a1 = a0 + Math.PI / 2;
  const p0 = { x: cx + r * Math.cos(a0), y: cy + r * Math.sin(a0) };
  const p2 = { x: cx + r * Math.cos(a1), y: cy + r * Math.sin(a1) };
  const mx = cx + r * 1.1 * Math.cos((a0 + a1) / 2), my = cy + r * 1.1 * Math.sin((a0 + a1) / 2);
  sk.addStroke({
    id: `sun${q + 1}`, shape: 'quad', points: [p0, { x: mx, y: my }, p2],
    width: [5, 5], alpha: [0.9, 0.9], color: '#b3541e',
  });
}
// 树（主干 cubic + 4 根枝）
sk.addStroke({
  id: 'trunk', shape: 'cubic',
  points: [{ x: 250, y: 900 }, { x: 245, y: 800 }, { x: 265, y: 720 }, { x: 255, y: 640 }],
  width: [14, 5], alpha: [1, 1], color: '#3b2f2f',
});
for (let i = 0; i < 4; i++) {
  const y = 700 - i * 22;
  const dir = i % 2 ? 1 : -1;
  sk.addStroke({
    id: `branch${i + 1}`, shape: 'quad',
    points: [{ x: 255, y }, { x: 255 + dir * 60, y: y - 30 }, { x: 255 + dir * 110, y: y - 20 }],
    width: [6, 1.5], alpha: [0.95, 0.5], color: '#3b2f2f',
  });
}
// 阴影排线（一组平行 line）
for (let i = 0; i < 9; i++) {
  sk.addStroke({
    id: `hatch${i + 1}`, shape: 'line',
    points: [{ x: 320 + i * 26, y: 930 }, { x: 360 + i * 26, y: 1010 }],
    width: [3, 1], alpha: [0.8, 0.25],
  });
}
// 横贯全页的辅助长线：标记 assist，不参与分块
sk.addStroke({
  id: 'guide', shape: 'line', assist: true,
  points: [{ x: 40, y: 1080 }, { x: 1200, y: 1080 }],
  width: [2, 2], alpha: [0.35, 0.35], color: '#94a3b8',
});

const b2 = sk.autoDetectBlocks(24);
console.log('\n[山景素描] 自动分块：');
console.log(b2.map((b) => `  ${b.id}: ${b.strokeIds.join(',')}  bbox≈${Math.round(b.bbox.minX)},${Math.round(b.bbox.minY)}–${Math.round(b.bbox.maxX)},${Math.round(b.bbox.maxY)}`).join('\n'));

sk.fillBlock(b2[0].id, '#dbeafe', 0.45, 'hull'); // 山体区域
if (b2[1]) sk.fillBlock(b2[1].id, '#fde68a', 0.55, 'hull'); // 太阳区域
// 填色用 hull（凸包）以覆盖笔迹之间的空隙；band 为文档原样（只贴线描边）
// 命中测试
console.log('  hitTest(255,760) →', sk.hitTest(255, 760), '（期望命中树的块）');
console.log('  hitTest(60,60)   →', sk.hitTest(60, 60), '（期望 null）');

sk.addEraser({ from: { x: 980, y: 300 }, to: { x: 1060, y: 300 }, radius: 34 }); // 太阳上高光
sk.addEraser({ from: { x: 120, y: 900 }, to: { x: 220, y: 900 }, radius: 16, alpha: 0.35 }); // 柔边擦

sk.setPaperTexture({ alpha: 0.09, seed: 20261219 });

await sk.renderPNG('out/sketch-landscape.png');
await sk.save('out/sketch-landscape.json');

// 回放验证：另起实例读 JSON 重绘
const replay = new SketchEngine(150);
replay.loadJSON(fs.readFileSync('out/sketch-landscape.json', 'utf8'));
await replay.renderPNG('out/sketch-landscape-replay.png');

console.log('\n输出文件：');
for (const f of fs.readdirSync('out')) console.log('  out/' + f);

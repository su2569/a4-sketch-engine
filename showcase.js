// showcase.js — 生成展示图：笔触模式对比 / 竹节放大 / 填色越线修复 / 按编号改线 / 透明线框 / 填色撤销
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

const OUT = 'out';
async function load(p) { return loadImage(fs.readFileSync(p)); }

// 测试字体是否可用
function fontWorks() {
  const c = createCanvas(60, 30).getContext('2d');
  c.font = '20px sans-serif';
  c.fillStyle = '#000';
  c.fillText('Ag', 2, 22);
  const d = c.getImageData(0, 0, 60, 30).data;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 200) return true;
  return false;
}
const HAS_FONT = fontWorks();
console.log('位图字体可用:', HAS_FONT);

/** 把若干子图竖排/横排，带标题条 */
async function grid(tiles, cols, tileW, labelH = 34, aspect = 1) {
  const rows = Math.ceil(tiles.length / cols);
  const cellH = Math.round(tileW * aspect);
  const c = createCanvas(cols * tileW, rows * (cellH + labelH));
  const x = c.getContext('2d');
  x.fillStyle = '#f8fafc';
  x.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < tiles.length; i++) {
    const cx = (i % cols) * tileW, cy = Math.floor(i / cols) * (tileW + labelH);
    const img = await load(tiles[i].file);
    const scale = Math.min(tileW / img.width, cellH / img.height);
    const dw = Math.round(img.width * scale), dh = Math.round(img.height * scale);
    x.fillStyle = '#ffffff';
    x.fillRect(cx, cy, tileW, cellH);
    x.drawImage(img, cx + Math.round((tileW - dw) / 2), cy + Math.round((cellH - dh) / 2), dw, dh);
    x.strokeStyle = '#cbd5e1';
    x.strokeRect(cx + 0.5, cy + 0.5, tileW - 1, cellH - 1);
    x.fillStyle = '#0f172a';
    x.fillRect(cx, cy + cellH, tileW, labelH);
    if (HAS_FONT) {
      x.fillStyle = '#ffffff';
      x.font = '17px sans-serif';
      x.fillText(tiles[i].label, cx + 10, cy + cellH + 23);
    }
  }
  return c.toBuffer('image/png');
}

const CURVE7 = [
  { x: 60, y: 120 }, { x: 320, y: 40 }, { x: 620, y: 210 }, { x: 900, y: 90 },
];

/* ---------- A. 七种笔触模式总览 ---------- */
{
  const e = new SketchEngine(96);
  const modes = ['segment', 'pi', 'stamp', 'ribbon', 'chain', 'sketchy', 'spline'];
  modes.forEach((m, i) => {
    e.addStroke({
      id: m, shape: 'cubic', mode: m,
      points: CURVE7.map((p) => ({ x: p.x + 20, y: p.y + i * 250 })),
      width: [16, 4], alpha: [1, 1], color: '#1e293b', segments: 32,
      spacing: m === 'pi' ? 3 : undefined,
    });
  });
  await e.renderPNG(`${OUT}/展示-笔触模式.png`);
}

/* ---------- B. 竹节放大对比：粗端渐变段 + 急弯段 ---------- */
{
  const PTS = [{ x: 500, y: 1500 }, { x: 900, y: 600 }, { x: 1500, y: 1900 }, { x: 2100, y: 900 }];
  const probe = new SketchEngine(300);
  probe.addStroke({ id: 'probe', shape: 'cubic', points: PTS, width: [42, 12], alpha: [1, 1], segments: 48 });
  const cl = probe._centerline(probe.doc.strokes[0], 800);
  const arcLen = probe._arcTable(probe.doc.strokes[0]).total;

  const MODES = [
    ['segment', 48, undefined, `原稿 segment@48 · 每段 ${Math.round(arcLen / 48)}px`],
    ['segment', 240, undefined, `segment@240 · 每段 ${Math.round(arcLen / 240)}px`],
    ['pi', 48, 2, 'pi · 沿弧长每 2px 一个圆点'],
    ['ribbon', 48, undefined, 'ribbon · 变宽多边形一次填充'],
    ['chain', 48, undefined, 'chain · 主体+半圆帽单一闭合轮廓'],
  ];

  async function makeZoom(u0, u1, outName, title) {
    const slice = cl.slice(Math.round(cl.length * u0), Math.round(cl.length * u1));
    const xs = slice.map((q) => q.x), ys = slice.map((q) => q.y);
    const PX = 55, PY = 65;
    const crop = {
      sx: Math.round(Math.min(...xs) - PX), sy: Math.round(Math.min(...ys) - PY),
      sw: Math.round(Math.max(...xs) - Math.min(...xs) + PX * 2),
      sh: Math.round(Math.max(...ys) - Math.min(...ys) + PY * 2),
    };
    const Z = Math.max(2, Math.min(4, Math.round(1000 / crop.sw)));
    const files = [];
    for (const [m, seg, sp, desc] of MODES) {
      const e = new SketchEngine(300);
      e.addStroke({ shape: 'cubic', mode: m, points: PTS, width: [42, 12], alpha: [1, 1], color: '#000000', segments: seg, spacing: sp });
      await e.renderPNG(`${OUT}/_z.png`);
      const img = await load(`${OUT}/_z.png`);
      const c = createCanvas(crop.sw * Z, crop.sh * Z);
      const x = c.getContext('2d');
      x.fillStyle = '#ffffff';
      x.fillRect(0, 0, c.width, c.height);
      x.imageSmoothingEnabled = false;
      x.drawImage(img, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.sw * Z, crop.sh * Z);
      // 数一下边界上的"鼓点"：沿上边界找局部凸峰
      const d = x.getImageData(0, 0, c.width, c.height).data;
      const top = [];
      for (let cx2 = 0; cx2 < c.width; cx2 += 2) {
        let y0 = -1;
        for (let cy2 = 0; cy2 < c.height; cy2++) { const i = (cy2 * c.width + cx2) * 4; if (d[i] < 100) { y0 = cy2; break; } }
        top.push(y0);
      }
      let bumps = 0;
      for (let i = 3; i < top.length - 3; i++) {
        const a = top[i - 3], b = top[i], e2 = top[i + 3];
        if (a >= 0 && b >= 0 && e2 >= 0 && b < a - 2 && b <= e2 - 2) bumps++;
      }
      const label = `${desc} · 上边界凸峰 ${bumps} 个`;
      const f = `${OUT}/放大-${m}-${Math.round(u0 * 100)}.png`;
      fs.writeFileSync(f, c.toBuffer('image/png'));
      files.push({ file: f, label });
      console.log(`  [${title}] ${label}`);
    }
    fs.writeFileSync(`${OUT}/${outName}`, await grid(files, 1, crop.sw * Z, 40, crop.sh / crop.sw));
  }

  await makeZoom(0.03, 0.20, '展示-竹节放大-粗端.png', '粗端渐变');
  await makeZoom(0.30, 0.50, '展示-竹节放大-中段.png', '中段');
}

/* ---------- C. 填色越线修复对比 ---------- */
{
  const box = (pad) => {
    const e = new SketchEngine(150);
    const seg = (id, points) => e.addStroke({ id, shape: 'line', points, width: [6, 6], alpha: [1, 1], color: '#111827' });
    seg('top', [{ x: 300, y: 400 }, { x: 900, y: 400 }]);
    seg('bot', [{ x: 300, y: 800 }, { x: 900, y: 800 }]);
    seg('lft', [{ x: 300, y: 400 }, { x: 300, y: 800 }]);
    seg('rgt', [{ x: 900, y: 400 }, { x: 900, y: 800 }]);
    seg('diag', [{ x: 300, y: 400 }, { x: 900, y: 800 }]);
    e.autoDetectBlocks(10);
    e.fillBlock('B1', '#ef4444', 0.9, 'hull', pad == null ? {} : { pad });
    return e;
  };
  const files = [];
  await box(8).renderPNG(`${OUT}/_c-old.png`);
  files.push({ file: `${OUT}/_c-old.png`, label: '外扩 8px：红色顶出黑色线框外（问题现场）' });
  await box(null).renderPNG(`${OUT}/_c-new.png`);
  files.push({ file: `${OUT}/_c-new.png`, label: '默认外扩 0：红色止于线稿中心线，不再越线' });
  await box(-3).renderPNG(`${OUT}/_c-in.png`);
  files.push({ file: `${OUT}/_c-in.png`, label: '内缩 3px：红色严格退到线稿内缘' });
  fs.writeFileSync(`${OUT}/展示-填色越线修复.png`, await grid(files, 1, 620, 36, 297/210));
}

/* ---------- D. 按编号改线 / 隐藏 ---------- */
{
  const build = (kind) => {
    const e = new SketchEngine(150);
    const seg = (id, points, w = [4, 4]) => e.addStroke({ id, shape: 'free', points, width: w, alpha: [1, 1], color: '#1f2937', segments: 24 });
    seg('line:top', [{ x: 120, y: 260 }, { x: 420, y: 210 }, { x: 760, y: 270 }, { x: 1080, y: 220 }], [10, 4]);
    seg('line:mid', [{ x: 120, y: 620 }, { x: 460, y: 560 }, { x: 820, y: 660 }, { x: 1100, y: 600 }], [8, 3]);
    seg('line:bot', [{ x: 120, y: 980 }, { x: 400, y: 1040 }, { x: 780, y: 940 }, { x: 1100, y: 1010 }], [7, 3]);
    seg('line:hatch', [{ x: 200, y: 1150 }, { x: 420, y: 1210 }, { x: 660, y: 1150 }, { x: 900, y: 1220 }], [5, 2]);
    e.autoDetectBlocks(30);
    if (kind === 'recolor') e.recolorStrokes(['line:top', 'line:bot'], '#2563eb');
    if (kind === 'hide') e.hideStrokes(['line:mid', 'line:hatch']);
    if (kind === 'block') e.recolorStrokes(e.doc.blocks[0].id, '#16a34a');
    return e;
  };
  const files = [];
  for (const [kind, label] of [
    ['orig', '原稿（4 条线，编号 line:top / mid / bot / hatch）'],
    ['recolor', 'recolorStrokes(["line:top","line:bot"], "#2563eb") → 选中的两条换蓝'],
    ['hide', 'hideStrokes(["line:mid","line:hatch"]) → 选中两条替换成纸白，即"去线"'],
  ]) {
    const f = `${OUT}/_d-${kind}.png`;
    await build(kind).renderPNG(f);
    files.push({ file: f, label });
  }
  fs.writeFileSync(`${OUT}/展示-按编号改线.png`, await grid(files, 1, 620, 36, 297/210));
}

/* ---------- E. 透明线框（在色块上规划新改动） ---------- */
{
  const e = new SketchEngine(150);
  // 一个已填色的区域
  const seg = (id, points) => e.addStroke({ id, shape: 'free', points, width: [6, 6], alpha: [1, 1], color: '#1f2937', segments: 20 });
  seg('r1', [{ x: 200, y: 320 }, { x: 520, y: 250 }, { x: 860, y: 330 }, { x: 1120, y: 270 }]);
  seg('r2', [{ x: 200, y: 320 }, { x: 520, y: 430 }, { x: 860, y: 350 }, { x: 1120, y: 420 }]);
  seg('r3', [{ x: 260, y: 560 }, { x: 560, y: 500 }, { x: 900, y: 580 }]);
  e.autoDetectBlocks(40);
  e.fillBlock('B1', '#dbeafe', 0.85, 'hull');
  if (e.doc.blocks[1]) e.fillBlock(e.doc.blocks[1].id, '#dcfce7', 0.8, 'hull');
  // 透明线框：规划在这块上重新画什么
  e.addOverlay({
    id: 'plan-A', blockId: 'B1', color: '#ef4444', alpha: 0.55, width: 7,
    outline: 'hull', dash: [26, 16],
  });
  e.addOverlay({
    id: 'plan-B', points: [{ x: 300, y: 290 }, { x: 560, y: 380 }, { x: 820, y: 280 }, { x: 1060, y: 360 }],
    shape: 'free', color: '#7c3aed', alpha: 0.75, width: 5,
  });
  e.addOverlay({
    id: 'plan-C', strokeIds: ['r3'], outline: 'bbox', color: '#f59e0b', alpha: 0.9, width: 6,
  });
  await e.renderPNG(`${OUT}/展示-透明线框.png`);
  console.log('  线框图层:', e.doc.overlays.map((o) => o.id).join(', '), '| 块:', e.doc.blocks.map((b) => `${b.id}(${b.strokeIds.join('+')})`).join(' '));
}

/* ---------- F. 填色撤销三连 ---------- */
{
  const e = new SketchEngine(150);
  const seg = (id, points) => e.addStroke({ id, shape: 'free', points, width: [6, 6], alpha: [1, 1], color: '#1f2937', segments: 20 });
  seg('a', [{ x: 200, y: 360 }, { x: 520, y: 280 }, { x: 860, y: 380 }, { x: 1120, y: 300 }]);
  seg('b', [{ x: 200, y: 360 }, { x: 520, y: 470 }, { x: 860, y: 400 }, { x: 1120, y: 470 }]);
  e.autoDetectBlocks(40);
  const files = [];
  e.fillBlock('B1', '#ef4444', 0.9, 'hull');
  await e.renderPNG(`${OUT}/_f-1.png`);
  files.push({ file: `${OUT}/_f-1.png`, label: '① fillBlock(B1, 红)' });
  e.fillBlock('B1', '#3b82f6', 0.9, 'hull');
  await e.renderPNG(`${OUT}/_f-2.png`);
  files.push({ file: `${OUT}/_f-2.png`, label: '② 改成蓝' });
  e.undo();
  await e.renderPNG(`${OUT}/_f-3.png`);
  files.push({ file: `${OUT}/_f-3.png`, label: '③ undo() → 回到红' });
  e.undo();
  await e.renderPNG(`${OUT}/_f-4.png`);
  files.push({ file: `${OUT}/_f-4.png`, label: '④ 再 undo() → 回到未填色（线稿完好）' });
  fs.writeFileSync(`${OUT}/展示-填色撤销.png`, await grid(files, 2, 560, 36, 297/210));
}

console.log('\n展示图：');
for (const f of fs.readdirSync(OUT).filter((x) => x.startsWith('展示'))) console.log('  ' + f);

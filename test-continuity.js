// test-continuity.js — 渐变笔触的连贯性（断线/接缝回归测试）
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };

const S = [{ x: 400, y: 1300 }, { x: 900, y: 500 }, { x: 1500, y: 1900 }, { x: 2100, y: 900 }];
const LOOP = [{ x: 400, y: 600 }, { x: 2200, y: 100 }, { x: 300, y: 200 }, { x: 2000, y: 900 }];

async function scan(pts, opts = {}) {
  const e = new SketchEngine({ width: 2400, height: 2000, background: '#00000000' });
  if (opts.fix === false) e.fixBamboo = false;
  e.addStroke({
    shape: 'cubic', mode: opts.mode || 'segment', points: pts,
    width: opts.width || [44, 12], alpha: opts.alpha || [0.85, 0.15],
    color: opts.color || '#000000', segments: opts.segments || 48,
    ...(opts.spacing ? { spacing: opts.spacing } : {}),
    ...(opts.slices ? { slices: opts.slices } : {}),
  });
  const f = 'out/_cont.png';
  await e.renderPNG(f);
  const img = await loadImage(fs.readFileSync(f));
  const c = createCanvas(img.width, img.height); const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  const line = e._centerline(e.doc.strokes[0], 800);
  const al = line.map((q) => { const k = (Math.round(q.y) * img.width + Math.round(q.x)) * 4; return d[k + 3]; });
  // 去趋势：比邻域滑动均值低 12 以上算"缝"
  const dips = [];
  for (let i = 5; i < al.length - 5; i++) {
    let s = 0; for (let j = i - 5; j <= i + 5; j++) s += al[j];
    if (s / 11 - al[i] > 12) dips.push(i);
  }
  const seams = [];
  for (const p of dips) {
    if (!seams.length || p - seams[seams.length - 1].end > 3) seams.push({ start: p, end: p, min: al[p] });
    else { const sl = seams[seams.length - 1]; sl.end = p; sl.min = Math.min(sl.min, al[p]); }
  }
  // 完全断掉（alpha < 25）的最长连续段
  let run = 0, maxRun = 0;
  for (const a of al) { if (a < 25) { run++; maxRun = Math.max(maxRun, run); } else run = 0; }
  return { seams: seams.length, maxRun, minAlpha: Math.min(...al) };
}

console.log('\n[C1] 渐变笔触（默认 segment@48，竹节修复开）');
for (const [name, mode] of [['segment', 'segment'], ['spline', 'spline'], ['ribbon', 'ribbon'], ['chain', 'chain'], ['pi', 'pi']]) {
  const r = await scan(S, { mode, spacing: mode === 'pi' ? 2 : undefined });
  ok(`${name}: 无缝`, r.seams === 0, `seams=${r.seams} 最长断口=${r.maxRun}px 最低alpha=${r.minAlpha}`);
}

console.log('\n[C2] segment 原生渲染（fixBamboo 关闭）也应无缝 —— 竹节已从渲染层根治');
{
  const r = await scan(S, { fix: false });
  ok('segment@48 关闭修复后依然无缝', r.seams === 0, `seams=${r.seams}`);
}

console.log('\n[C3] slices 超过段数不再产生断线');
for (const seg of [8, 12, 24]) {
  const r = await scan(S, { segments: seg });
  ok(`segments=${seg} 时无完全断口（alpha<25 的连续段为 0）`, r.maxRun === 0, `最长断口=${r.maxRun}px`);
}

console.log('\n[C4] 回环曲线（投影不单调）走兜底路径');
{
  const r = await scan(LOOP);
  ok('回环曲线仍能渲染且没有整段断口', r.seams < 10 && r.maxRun < 20, `seams=${r.seams} 最长断口=${r.maxRun}`);
}

console.log('\n[C5] 多组宽度/透明度组合');
for (const [w, a] of [[[40, 12], [1, 0.1]], [[10, 10], [0.8, 0.2]], [[60, 4], [1, 1]], [[4, 60], [0.3, 0.9]]]) {
  const r = await scan(S, { width: w, alpha: a });
  ok(`width[${w}] alpha[${a}] 无缝`, r.seams === 0, `seams=${r.seams}`);
}

console.log('\n[C6] 与未修复渲染的像素差异（证明真的变了）');
{
  const save = async (fix, file) => {
    const e = new SketchEngine({ width: 1200, height: 900 });
    if (!fix) e.fixBamboo = false;
    e.addStroke({ shape: 'cubic', points: S.map((p) => ({ x: p.x / 2, y: p.y / 2 })), width: [22, 6], alpha: [0.85, 0.15], segments: 48 });
    await e.renderPNG(file);
  };
  await save(true, 'out/_c-on.png'); await save(false, 'out/_c-off.png');
  ok('两种渲染结果不同（修复生效）', !fs.readFileSync('out/_c-on.png').equals(fs.readFileSync('out/_c-off.png')));
}

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

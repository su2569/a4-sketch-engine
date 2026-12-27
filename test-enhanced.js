// test-enhanced.js — 本轮三项改进的量化验证
//   A. segment 原生渲染无竹节（不依赖 fixBamboo）
//   B. Catmull-Rom 拟合（EasiNote 风格：降噪/张力/抽稀/centripetal）
//   C. 游戏级抗锯齿（FXAA 后处理 / SSAA 超采样）
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };

async function pixels(file) {
  const img = await loadImage(fs.readFileSync(file));
  const c = createCanvas(img.width, img.height);
  const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, data: x.getImageData(0, 0, img.width, img.height).data };
}

/* ============ A. 原生 segment 无竹节 ============ */
console.log('\n[A] segment 原生渲染（fixBamboo=false）渐变曲线无竹节');
{
  const PTS = [{ x: 400, y: 1300 }, { x: 900, y: 500 }, { x: 1500, y: 1900 }, { x: 2100, y: 900 }];
  const e = new SketchEngine(300, { fixBamboo: false });
  e.addStroke({ shape: 'cubic', points: PTS, width: [44, 12], alpha: [0.85, 0.15], color: '#000000', segments: 48 });
  await e.renderPNG('out/_enh-seg.png');
  const { data, w } = await pixels('out/_enh-seg.png');
  const line = e._centerline(e.doc.strokes[0], 1200);
  const grey = line.map((q) => {
    const i = (Math.round(q.y) * w + Math.round(q.x)) * 4;
    return (data[i] + data[i + 1] + data[i + 2]) / 3;
  });
  // 去趋势找节点
  const W = 7, sm = grey.map((_, i) => {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - W); j <= Math.min(grey.length - 1, i + W); j++) { s += grey[j]; n++; }
    return s / n;
  });
  const res = grey.map((v, i) => v - sm[i]);
  let nodes = 0;
  for (let i = 2; i < res.length - 2; i++) {
    if (res[i] < -1.5 && res[i] <= res[i - 1] && res[i] <= res[i + 1] && res[i] < res[i - 2] && res[i] < res[i + 2]) nodes++;
  }
  const rms = Math.sqrt(res.reduce((a, b) => a + b * b, 0) / res.length);
  ok('不开启强行修复时无周期竹节', nodes <= 3, `节点=${nodes}`);
  ok('灰度剖面平滑（RMS < 4）', rms < 4, `RMS=${rms.toFixed(2)}`);
  ok('fixBamboo 开关默认仍为 true', new SketchEngine(300).fixBamboo === true);
}

/* ============ B. Catmull-Rom 拟合 ============ */
console.log('\n[B] Catmull-Rom 曲线拟合（EasiNote 风格）');
{
  const e = new SketchEngine(150);
  // 抖动的手写折线（近似一条对角线的手绘点）
  const raw = [];
  for (let i = 0; i <= 12; i++) raw.push({ x: 100 + i * 40, y: 300 + i * 18 + (i % 2 ? 6 : -6) });

  // 降噪：抖动幅度应减小
  const fitted = e.fitCurve(raw, { smooth: 3, tension: 1, simplify: 0 });
  const jitter = (pts) => {
    let s = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const d = pts[i].y - (pts[i - 1].y + pts[i + 1].y) / 2;
      s += d * d;
    }
    return Math.sqrt(s / Math.max(1, pts.length - 2));
  };
  ok('低通降噪：抖动幅度显著减小', jitter(fitted) < jitter(raw) * 0.5, `${jitter(raw).toFixed(2)} → ${jitter(fitted).toFixed(2)}`);
  ok('降噪保持点数不变', fitted.length === raw.length);

  // RDP 抽稀：密集共线点应被大量精简
  const collinear = [];
  for (let i = 0; i <= 20; i++) collinear.push({ x: 100 + i * 20, y: 300 + i * 10 });
  const simplified = e.fitCurve(collinear, { smooth: 0, tension: 1, simplify: 2 });
  ok('RDP 抽稀：21 个共线点精简到极少', simplified.length <= 3, `${collinear.length} → ${simplified.length}`);
  ok('抽稀保留首尾端点', simplified[0].x === collinear[0].x && simplified[simplified.length - 1].x === collinear[collinear.length - 1].x);

  // tension：向邻点中点收缩，减小不规则起伏
  const flat = e.fitCurve(raw, { smooth: 0, tension: 0.2, simplify: 0 });
  ok('tension<1 使曲线更平直', jitter(flat) < jitter(raw) * 0.7, `${jitter(raw).toFixed(2)} → ${jitter(flat).toFixed(2)}`);

  // centripetal 避免过冲：急转控制点处不应大幅越过控制点
  const corner = [{ x: 100, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 200 }, { x: 100, y: 200 }];
  const cr = new SketchEngine(150);
  const poly = [];
  for (let i = 0; i <= 400; i++) {
    const t = i / 400;
    const seg = Math.min(Math.floor(t * 3), 2);
    poly.push(cr._sample(corner, 'cr', t));
  }
  const maxX = Math.max(...poly.map((p) => p.x));
  ok('centripetal 采样不过冲控制点包围盒', maxX <= 200 + 1e-6, `maxX=${maxX.toFixed(1)}`);

  // addStroke fit 自动设 shape='cr' 并固化控制点
  const b = new SketchEngine(150);
  b.addStroke({ fit: { smooth: 2, tension: 0.7, simplify: 3 }, points: raw, width: [8, 3], alpha: [1, 0.4] });
  ok('fit 自动切换 shape=cr', b.doc.strokes[0].shape === 'cr');
  ok('fit 参数被固化到文档', !!b.doc.strokes[0].fit && Array.isArray(b.doc.strokes[0].points));
  await b.renderPNG('out/_enh-cr.png');
  ok('cr 笔迹可渲染', fs.existsSync('out/_enh-cr.png'));

  // JSON 回放一致
  const json = b.toJSON();
  const b2 = new SketchEngine(150);
  b2.loadJSON(json);
  ok('fit 笔迹 JSON 回放保留 shape', b2.doc.strokes[0].shape === 'cr');
}

/* ============ C. 游戏级抗锯齿 ============ */
console.log('\n[C] 游戏级抗锯齿（FXAA + SSAA）');
{
  const diagonal = { shape: 'line', points: [{ x: 60, y: 60 }, { x: 540, y: 400 }], width: [4, 4], alpha: [1, 1], color: '#000000' };

  // 基线：无抗锯齿
  const base = new SketchEngine({ width: 600, height: 460, background: '#ffffff' });
  base.addStroke(diagonal);
  await base.renderPNG('out/_enh-aa-none.png');

  // FXAA
  const fx = new SketchEngine({ width: 600, height: 460, background: '#ffffff', antialias: 'fxaa' });
  fx.addStroke(diagonal);
  await fx.renderPNG('out/_enh-aa-fxaa.png');

  const pNone = await pixels('out/_enh-aa-none.png');
  const pFx = await pixels('out/_enh-aa-fxaa.png');

  // 统计斜线附近的中间灰度像素数（阶梯锯齿的边缘像素）
  const midGrey = (p) => {
    let n = 0;
    for (let i = 0; i < p.data.length; i += 4) {
      const g = p.data[i];
      if (g > 40 && g < 215) n++;
    }
    return n;
  };
  ok('FXAA 改变了斜线边缘像素', midGrey(pNone) !== midGrey(pFx), `中间灰 ${midGrey(pNone)} → ${midGrey(pFx)}`);

  // 平坦白底区域不受影响
  const corner = (p, x, y) => { const i = (y * p.w + x) * 4; return [p.data[i], p.data[i + 1], p.data[i + 2]]; };
  ok('FXAA 保持平坦白底（不误伤）', corner(pNone, 5, 5).join() === corner(pFx, 5, 5).join(), `none=${corner(pNone, 5, 5)} fxaa=${corner(pFx, 5, 5)}`);

  // SSAA：尺寸正确、斜线更平滑（中间灰像素增多）
  const ss = new SketchEngine({ width: 600, height: 460, background: '#ffffff' });
  ss.addStroke(diagonal);
  await ss.renderPNG('out/_enh-aa-ssaa.png', { antialias: 'ssaa', ssaaFactor: 2 });
  const pSs = await pixels('out/_enh-aa-ssaa.png');
  ok('SSAA 输出尺寸不变', pSs.w === 600 && pSs.h === 460, `${pSs.w}x${pSs.h}`);
  ok('SSAA 斜线边缘中间灰像素增多（更平滑）', midGrey(pSs) > midGrey(pNone), `${midGrey(pNone)} → ${midGrey(pSs)}`);

  // 默认 none 不改变既有输出
  const dn = new SketchEngine({ width: 600, height: 460, background: '#ffffff' });
  ok('默认 antialias=none', dn.antialias === 'none');

  // 组合模式
  const combo = new SketchEngine({ width: 200, height: 200, background: '#ffffff' });
  combo.addStroke({ shape: 'line', points: [{ x: 20, y: 20 }, { x: 180, y: 160 }], width: [3, 3], alpha: [1, 1] });
  await combo.renderPNG('out/_enh-aa-combo.png', { antialias: 'ssaa+fxaa', ssaaFactor: 2 });
  ok('ssaa+fxaa 组合模式可用', fs.existsSync('out/_enh-aa-combo.png'));
}

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

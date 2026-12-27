// showcase-enhanced.js — 本轮三项改进的对比展示图
import fs from 'fs';
import { createCanvas } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

const OUT = 'out';
if (!fs.existsSync(OUT)) fs.mkdirSync(OUT);
const save = (canvas, name) => { fs.writeFileSync(`${OUT}/${name}`, canvas.toBuffer('image/png')); console.log('生成：' + name); };
const lerp = (a, b, t) => a + (b - a) * t;

/* ---------- 1. 竹节：原生 segment（无竹节） vs 旧逐段 round 帽（有竹节） ---------- */
{
  const W = 1200, H = 360, HALF = 170;
  const pts = [{ x: 60, y: 105 }, { x: 300, y: 35 }, { x: 620, y: 150 }, { x: 1120, y: 70 }];
  const stroke = { shape: 'cubic', points: pts, width: [30, 8], alpha: [0.85, 0.2], color: '#1f2937', segments: 48 };

  // 上半：新版原生 segment（离屏不透明 + 渐变遮罩，无竹节）
  const top = new SketchEngine({ width: W, height: HALF, background: '#ffffff', fixBamboo: false });
  top.addStroke(stroke);
  top.render();

  // 下半：旧行为手工模拟（逐段 round 帽 + 逐段 alpha，会叠加出鼓点）
  const bot = createCanvas(W, HALF);
  const bx = bot.getContext('2d');
  bx.fillStyle = '#ffffff'; bx.fillRect(0, 0, W, HALF);
  bx.strokeStyle = '#1f2937'; bx.lineCap = 'round';
  const segs = 48;
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs, t1 = (i + 1) / segs, tm = (t0 + t1) / 2;
    const pa = top._sample(pts, 'cubic', t0), pb = top._sample(pts, 'cubic', t1);
    bx.lineWidth = lerp(30, 8, tm);
    bx.globalAlpha = lerp(0.85, 0.2, tm);
    bx.beginPath(); bx.moveTo(pa.x, pa.y); bx.lineTo(pb.x, pb.y); bx.stroke();
  }
  bx.globalAlpha = 1;

  // 拼接到一张图 + 标注
  const out = createCanvas(W, H);
  const ox = out.getContext('2d');
  ox.fillStyle = '#ffffff'; ox.fillRect(0, 0, W, H);
  ox.drawImage(top.canvas, 0, 0);
  ox.drawImage(bot, 0, HALF);
  ox.fillStyle = '#374151'; ox.font = 'bold 16px sans-serif';
  ox.fillText('① 原生 segment（不开启强行修复）：平滑渐变，无竹节', 40, 26);
  ox.fillText('② 旧逐段 round 帽：接点 alpha 二次叠加 → 周期性鼓点', 40, HALF + 26);
  ox.strokeStyle = '#e5e7eb'; ox.beginPath(); ox.moveTo(0, HALF); ox.lineTo(W, HALF); ox.stroke();
  save(out, '展示-竹节原生修复.png');
}

/* ---------- 2. Catmull-Rom 拟合：抖动手绘 vs 拟合后 ---------- */
{
  const W = 1200, H = 700;
  const c = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  const raw = [];
  for (let i = 0; i <= 24; i++) {
    raw.push({ x: 80 + i * 44, y: 350 + Math.sin(i * 0.5) * 90 + (i % 2 ? 7 : -7) });
  }
  const fit = c.fitCurve(raw, { smooth: 3, tension: 0.6, simplify: 4 });

  // 手工画两层（避免 renderPNG 重绘覆盖）
  const out = createCanvas(W, H);
  const ox = out.getContext('2d');
  ox.fillStyle = '#ffffff'; ox.fillRect(0, 0, W, H);
  // 原始抖动（灰）
  ox.strokeStyle = '#9ca3af'; ox.lineWidth = 3; ox.lineCap = 'round'; ox.lineJoin = 'round';
  ox.beginPath();
  const rawPts = [];
  for (let i = 0; i <= 240; i++) rawPts.push(c._sample(raw, 'free', i / 240));
  ox.moveTo(rawPts[0].x, rawPts[0].y);
  for (const p of rawPts) ox.lineTo(p.x, p.y);
  ox.stroke();
  // 拟合后（蓝）
  ox.strokeStyle = '#2563eb'; ox.lineWidth = 6; ox.globalAlpha = 0.85;
  ox.beginPath();
  const fitPts = [];
  for (let i = 0; i <= 240; i++) fitPts.push(c._sample(fit, 'cr', i / 240));
  ox.moveTo(fitPts[0].x, fitPts[0].y);
  for (const p of fitPts) ox.lineTo(p.x, p.y);
  ox.stroke();
  ox.globalAlpha = 1;
  // 标注
  ox.fillStyle = '#374151'; ox.font = 'bold 17px sans-serif';
  ox.fillText('Catmull-Rom 曲线拟合（EasiNote 风格）', 60, 50);
  ox.fillStyle = '#9ca3af'; ox.fillText('原始抖动手绘采样（灰，24 点）', 60, 620);
  ox.fillStyle = '#2563eb'; ox.fillText(`拟合后：降噪 → 张力 → centripetal 插值（蓝，控制点 ${raw.length} → ${fit.length}）`, 60, 648);
  save(out, '展示-CatmullRom拟合.png');
}

/* ---------- 3. 抗锯齿：无 / FXAA / SSAA ---------- */
{
  const W = 900, H = 300;
  const draw = (engine) => {
    engine.addStroke({ shape: 'line', points: [{ x: 40, y: 60 }, { x: 860, y: 250 }], width: [5, 5], alpha: [1, 1], color: '#111827' });
    engine.addStroke({ shape: 'quad', points: [{ x: 40, y: 200 }, { x: 450, y: 120 }, { x: 860, y: 220 }], width: [2.5, 2.5], alpha: [1, 1], color: '#b91c1c' });
  };
  const none = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  draw(none); await none.renderPNG(`${OUT}/展示-AA-none.png`);
  console.log('生成：展示-AA-none.png');

  const fx = new SketchEngine({ width: W, height: H, background: '#ffffff', antialias: 'fxaa' });
  draw(fx); await fx.renderPNG(`${OUT}/展示-AA-fxaa.png`);
  console.log('生成：展示-AA-fxaa.png');

  const ss = new SketchEngine({ width: W, height: H, background: '#ffffff' });
  draw(ss); await ss.renderPNG(`${OUT}/展示-AA-ssaa.png`, { antialias: 'ssaa', ssaaFactor: 3 });
  console.log('生成：展示-AA-ssaa.png');
}

console.log('\n全部展示图已生成。');

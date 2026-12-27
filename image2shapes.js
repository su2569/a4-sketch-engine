// image2shapes.js — 图片自动矢量化 → 上万个 shape → 引擎渲染复刻（CLI）
//
// 核心算法在 vectorize.js（CLI / MCP / DSL 共用），本文件只负责：
//   参数解析 → 调矢量化 → 把形状灌进 SketchEngine → 渲染 PNG → 与原图算 MAE。
//
// 用法：node image2shapes.js <源图> [输出.png]
//
// 环境变量：
//   COLORS        调色板色数（默认 512；实测比 256 更接近原图，代价是形状数约 +20%）
//   MEDIAN        矢量化前 n×n 中值滤波（v11 默认 0=关闭；3/5 仅在需要平滑时显式传）
//   MIN_AREA      丢弃像素数小于该值的连通分量（默认 1，实测最佳；调大会把细节并进邻色）
//   STROKE_W      同色描边宽度（默认 0=不描边；实测 0 比 1px 更贴近原图且无线稿毛边，
//                 需要描边填缝的旧配置可传 1）
//   STROKE_UNDER=1 描边与填色分两批渲染（原始 d 已无缝，一般不需要）
//   UNDERLAY_DIV  缝隙底图降采样倍数（默认 2；仅 GAP_FILL=blur 时有效）
//   AA            fxaa | ssaa | none（默认 ssaa，仅影响渲染，不进缓存键）
//   SSAA_FACTOR   SSAA 倍数（默认 2）
//   GAP_FILL      blur（默认，2× 下采样模糊底图垫纸层）| white | dominant
//   CACHE_DIR     缓存目录（默认 .cache）
//   NOCACHE=1     完全禁用缓存：不读也不写
//   REVECTORIZE=1 跳过读缓存，强制重新矢量化并覆盖缓存
//   FORCE_REDRAW=1 强制重绘（即使输出与统计都已存在）

import fs from 'fs';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';
import {
  vectorizeImage, readShapes, normalizeOptions, VECTOR_VERSION,
} from './vectorize.js';

/* 命令行参数：前两个位置参数固定是 <源图> [输出.png]，其余 --key value 形式的旗帜覆盖同名环境变量。
 * 这样既能用 `node image2shapes.js a.jpg out/a.png --colors 512 --stroke-width 0` 一步跑完，
 * 也兼容旧的环境变量调参方式（旗帜优先级更高）。 */
const rawArgv = process.argv.slice(2);
const flagMap = {
  colors: 'COLORS', median: 'MEDIAN', 'min-area': 'MIN_AREA', 'stroke-width': 'STROKE_W',
  'stroke-under': 'STROKE_UNDER', 'underlay-div': 'UNDERLAY_DIV', aa: 'AA',
  'ssaa-factor': 'SSAA_FACTOR', 'gap-fill': 'GAP_FILL', 'cache-dir': 'CACHE_DIR',
  nocache: 'NOCACHE', revectorize: 'REVECTORIZE', 'force-redraw': 'FORCE_REDRAW',
};
const posArgs = [];
for (let i = 0; i < rawArgv.length; i++) {
  const t = rawArgv[i];
  if (t.startsWith('--')) {
    const key = t.slice(2);
    const envKey = flagMap[key];
    if (!envKey) { console.error(`未知参数：${t}\n可用参数：${Object.keys(flagMap).map((k) => `--${k}`).join(' ')}`); process.exit(2); }
    const next = rawArgv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      process.env[envKey] = '1';
    } else {
      process.env[envKey] = next;
      i++;
    }
  } else {
    posArgs.push(t);
  }
}
const SRC = posArgs[0] || '/root/userdata/attachment/mmexport1797744776715.jpg';
const OUT = posArgs[1] || 'out/展示-复刻-上万形状.png';
const OUT_JSON = OUT.replace(/\.png$/, '.json');

if (!fs.existsSync(SRC)) {
  console.error(`源图不存在：${SRC}\n用法：node image2shapes.js <源图> [输出.png] [--colors 512] [--stroke-width 0] [--aa ssaa]`);
  process.exit(1);
}

/* ---------- 0. 参数 ---------- */
// STROKE_W 默认 0（不描边）：v11 平铺后无缝隙，实测无描边 + SSAA 的 MAE 最低（a 1.40 / b 2.42 / c 1.33，512 色），
// 描边 1px 会把色块边界外扩一圈，在浅色细节区形成深色毛边。确实要封缝可显式传 STROKE_W=1。
const STROKE_W = +(process.env.STROKE_W != null ? process.env.STROKE_W : 0);
const AA = process.env.AA || 'ssaa';
// 底图降采样倍数：越小底图越锐利，缝隙里露出的是更接近真实的颜色。
// 1/16 时高对比边缘（黑线 vs 白）会被糊成灰，缝隙显脏；2 实测 MAE 最低（4.75）。
const UNDERLAY_DIV = Math.max(1, +(process.env.UNDERLAY_DIV || 2));
// STROKE_UNDER=1：描边单独成一批、全部垫在填色之下（双通道渲染）。
// 小碎块的描边不再压在邻近亮色块上形成深色点，同时仍能填住形状间缝隙。
const STROKE_UNDER = process.env.STROKE_UNDER === '1';
const GAP_FILL = (process.env.GAP_FILL || 'blur').toLowerCase();
const SSAA_FACTOR = Math.max(1, +(process.env.SSAA_FACTOR || 2));
const AA_OPTS = AA === 'ssaa' ? { antialias: 'ssaa', ssaaFactor: SSAA_FACTOR } : { antialias: AA };
const USE_CACHE = !process.env.NOCACHE;
const REVECTORIZE = !!process.env.REVECTORIZE;
const FORCE_REDRAW = !!process.env.FORCE_REDRAW;
const CACHE_DIR = process.env.CACHE_DIR || '.cache';

// 矢量化参数（环境变量可覆盖 vectorize.js 的默认值）
const vOpts = normalizeOptions({
  colors: process.env.COLORS,
  median: process.env.MEDIAN,
  minArea: process.env.MIN_AREA,
});

/* ---------- 1. 矢量化（带缓存） ---------- */
const vec = await vectorizeImage(SRC, CACHE_DIR, vOpts, {
  log: (m) => console.log(m),
  reuseCache: USE_CACHE,
  force: REVECTORIZE,
});
const { W, H, cacheFile } = vec;
let shapeCount = vec.shapes;
const nColors = vec.colors;

/* ---------- 2. 读原图（用于 MAE 对比与可选底图） ---------- */
const img = await loadImage(fs.readFileSync(SRC));
const cv = createCanvas(W, H);
const cx = cv.getContext('2d');
cx.drawImage(img, 0, 0);

/** 模糊底图：仅 GAP_FILL=blur 的兼容路径（v7 起原始 d 已无缝，默认不需要） */
function buildBlurUnderlay() {
  const w2 = Math.max(2, Math.round(W / UNDERLAY_DIV)), h2 = Math.max(2, Math.round(H / UNDERLAY_DIV));
  const small = createCanvas(w2, h2);
  const sc = small.getContext('2d');
  sc.imageSmoothingEnabled = true; sc.imageSmoothingQuality = 'high';
  sc.drawImage(cv, 0, 0, w2, h2);
  const big = createCanvas(W, H);
  const bc = big.getContext('2d');
  bc.imageSmoothingEnabled = true; bc.imageSmoothingQuality = 'high';
  bc.drawImage(small, 0, 0, W, H);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const up = path.join(CACHE_DIR, `underlay${UNDERLAY_DIV}-${path.basename(cacheFile, '.json')}.png`);
  fs.writeFileSync(up, big.toBuffer('image/png'));
  return up;
}

/* ---------- 3. 灌进引擎 + 渲染（可跳过，但统计照常刷新） ---------- */
// 渲染参数指纹：STROKE_W / AA 不入缓存键，但变化时必须重绘，否则会复用旧 PNG
let prevStats = null;
try { prevStats = JSON.parse(fs.readFileSync(OUT_JSON, 'utf8')); } catch { /* 首次运行 */ }
const renderMatches = prevStats
  && prevStats.strokeWidth === STROKE_W
  && prevStats.aa === AA
  && (prevStats.ssaaFactor || 2) === SSAA_FACTOR
  && prevStats.gapFill === GAP_FILL
  && prevStats.underlayDiv === UNDERLAY_DIV
  && prevStats.strokeUnder === STROKE_UNDER
  && prevStats.shapes === shapeCount;
const skipDraw = !FORCE_REDRAW && fs.existsSync(OUT) && !!renderMatches;

if (skipDraw) {
  console.log(`输出与统计均匹配，跳过绘制：${OUT}（FORCE_REDRAW=1 可强制重绘）`);
} else {
  const e = new SketchEngine({
    width: W, height: H,
    background: GAP_FILL === 'dominant' ? vec.dominantHex : '#ffffff',
  });
  e._pushHistory = () => {}; // 上万形状不逐步压栈
  if (GAP_FILL === 'blur') {
    const up = path.resolve(buildBlurUnderlay());
    e.addImage({ path: up, center: { x: W / 2, y: H / 2 }, layer: 'paper' });
    console.log(`缝隙填充：模糊底图 ${up}`);
  } else {
    console.log(`缝隙填充：${GAP_FILL === 'dominant' ? `主色 ${vec.dominantHex}` : '白纸'}`);
  }
  const t1 = Date.now();
  /* v11：d 为像素边界平铺路径，相邻色块共享同一条整数边界，evenodd 填充严丝合缝。
   * NDJSON 每行是一色（同色连通分量已合并成一条 d），顺序为面积降序（大块先铺、细节后盖），
   * 即底→顶层序，所以 z 直接用递增下标即可，不需要再排序。 */
  let i = 0;
  for (const s of readShapes(cacheFile)) {
    const def = { id: `sh${i}`, d: s.d, fill: s.fill, z: i, layer: 'ink' };
    // v11 合并后无逐形状描边开关，显式 STROKE_W>0 时统一挂同色描边
    if (STROKE_W > 0) { def.stroke = s.fill; def.strokeWidth = STROKE_W; }
    e.addShape(def);
    i++;
  }
  console.log(`addShape: ${i} 个，${Date.now() - t1}ms`);
  if (i !== shapeCount) console.warn(`⚠ 形状数不一致：缓存元数据 ${shapeCount}，实际读入 ${i}`);

  const outDir = path.dirname(OUT);
  if (outDir && outDir !== '.') fs.mkdirSync(outDir, { recursive: true });
  const t2 = Date.now();
  await e.renderPNG(OUT, AA_OPTS);
  console.log(`渲染: ${Date.now() - t2}ms → ${OUT}`);
}

/* ---------- 4. 与原图对比（无论是否重绘都执行，保证 stats 始终最新） ---------- */
const outCv = createCanvas(W, H);
const ox = outCv.getContext('2d');
const outImg = await loadImage(fs.readFileSync(OUT));
ox.drawImage(outImg, 0, 0);
const a = cx.getImageData(0, 0, W, H).data;
const b = ox.getImageData(0, 0, W, H).data;
let sum = 0, n = 0;
for (let i = 0; i < a.length; i += 4) {
  sum += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  n += 3;
}
console.log(`平均绝对误差 MAE = ${(sum / n).toFixed(2)} / 255`);

fs.writeFileSync(OUT_JSON, JSON.stringify({
  W, H,
  shapes: shapeCount,
  mae: +(sum / n).toFixed(2),
  colors: nColors,
  cached: vec.cached,
  revectorized: REVECTORIZE,
  skipDraw,
  strokeWidth: STROKE_W,
  aa: AA,
  ssaaFactor: SSAA_FACTOR,
  gapFill: GAP_FILL,
  underlayDiv: UNDERLAY_DIV,
  strokeUnder: STROKE_UNDER,
  params: vOpts,
  vectorVersion: VECTOR_VERSION,
}, null, 2));
console.log('统计已写入', OUT_JSON);

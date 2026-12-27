// vectorize.js — 图片矢量化核心（可复用模块）
//
// 从 image2shapes.js 抽出的纯函数库，供 CLI / MCP / DSL 共用，不依赖 process.argv。
// 一次矢量化 = 读图 → （可选中值滤波）→ 直方图 k-means 量化 → 像素边界平铺 → NDJSON 形状流。
//
// v11/v12 算法（都是踩过坑的）：
//   1. 量化用 5bit 直方图桶 k-means++（L1 分配 + mean 更新），再建 6bit LUT 逐像素映射：
//      比 imagetracer 的全像素 k-means++ 快一个量级，且稀有饱和色（异色瞳）一样保得住。
//   2. 矢量化不再走 imagetracer 的贝塞尔拟合，改为「像素级共享边界平铺」：
//      对量化索引图做 4-连通分量，沿同色像素边界走有向边环，共线压缩后得整数坐标路径。
//      相邻色块共享同一条边界，evenodd 填充天然严丝合缝 → 几何误差为零，
//      渲染 MAE 就等于纯量化 MAE（实测 64 色 0.6~2.5，512 色 ~1.3~2.0）。
//   3. 同色连通分量的所有环合并成一条 d（evenodd 自动处理嵌套孔洞），
//      形状数从「连通分量数（24~35 万）」降到「调色板色数」，渲染秒级完成。
//   4. 中值滤波默认关闭：过渡带像素被量化就近吸收，不再需要滤波压碎块；
//      旧版 3×3 滤波会抹掉 1~2px 细节，反而抬高 MAE。
//   5. v12 紧凑编码：每环起点绝对 M，后续拐点用相对 h/v（非常规段回退 l），NDJSON 体积较 v11 降 52%~58%。
//   6. 缓存用 NDJSON 流式写读：合并后每色一层，文件只有几百 KB~几十 MB。

import fs from 'node:fs';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { createCanvas, loadImage } from '@napi-rs/canvas';

/* 主动 GC：v8.setFlagsFromString 能在进程内打开 --expose-gc，
 * 于是普通 node 启动也能拿到 gc()，不必要求用户改启动参数。 */
export const gc = (() => {
  try {
    v8.setFlagsFromString('--expose-gc');
    return vm.runInNewContext('gc');
  } catch { return null; }
})();

/** 矢量化算法版本：改动调色板/滤波/解析逻辑时 +1，避免命中旧格式缓存 */
export const VECTOR_VERSION = 'v12';

/** 默认参数（与 image2shapes.js 的 CLI 默认值保持一致） */
export const DEFAULTS = Object.freeze({
  colors: 512,          // 调色板色数（实测 512 比 256 明显更接近原图）
  quantCycles: 4,       // k-means 精修轮数
  median: 0,            // 中值滤波核（0=关闭；v12 平铺方案下默认关闭，滤波会抹 1~2px 细节反而抬高 MAE）
  minArea: 1,           // 丢弃像素数小于该值的连通分量（实测 1 最佳：只丢面积 0 的空分量）
  strokeMin: 6,         // 保留字段（v12 合并后无逐形状描边开关，仅兼容旧调用方）
  gcEvery: 16,          // 每处理多少色触发一次 GC
});

/** RGB → #rrggbb */
export function rgbHex(r, g, b) {
  const h = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

/** 确定性伪随机（保证同一张图每次矢量化结果一致） */
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 中值滤波：逐通道取邻域中位数，抹平 1~2px 抗锯齿过渡带而保住线稿 */
export function medianFilter(imgd, k) {
  if (k < 3) return imgd;
  const { width: w, height: h, data } = imgd;
  const r = (k - 1) >> 1;
  const out = new Uint8ClampedArray(data.length);
  out.set(data);
  const hist = new Uint32Array(256);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        hist.fill(0);
        let n = 0;
        for (let dy = -r; dy <= r; dy++) {
          const yy = Math.min(h - 1, Math.max(0, y + dy));
          for (let dx = -r; dx <= r; dx++) {
            const xx = Math.min(w - 1, Math.max(0, x + dx));
            hist[data[(yy * w + xx) * 4 + ch]]++;
            n++;
          }
        }
        const mid = n >> 1;
        let acc = 0, v = 0;
        for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > mid) { v = i; break; } }
        out[di + ch] = v;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * 直方图 k-means 量化（v11 起）：5bit 桶统计颜色直方图 → 只对非空桶跑 k-means++ → 6bit LUT 逐像素映射。
 * @param {{width:number,height:number,data:Uint8ClampedArray}} imageData
 * @param {number} colors 目标色数
 * @param {{iters?:number, lutBits?:number}} opts
 * @returns {{labels:Int32Array, palette:Array<{r:number,g:number,b:number,a:number}>, dominantHex:string, bins:number}}
 */
export function histQuantize(imageData, colors, opts = {}) {
  const { width: W, height: H, data } = imageData;
  const N = W * H;
  const k = Math.max(2, Math.min(4096, colors | 0));
  const iters = Math.max(0, opts.iters != null ? opts.iters | 0 : 4);
  const lutBits = Math.max(1, Math.min(7, opts.lutBits != null ? opts.lutBits | 0 : 6));

  // ① 5bit 桶直方图（只对非空桶跑 k-means）
  const BINS = 1 << 15;
  const cnt = new Uint32Array(BINS);
  const sr = new Float64Array(BINS), sg = new Float64Array(BINS), sb = new Float64Array(BINS);
  for (let i = 0; i < N; i++) {
    const o = i * 4;
    if (data[o + 3] < 8) continue;
    const b = ((data[o] >> 3) << 10) | ((data[o + 1] >> 3) << 5) | (data[o + 2] >> 3);
    cnt[b]++; sr[b] += data[o]; sg[b] += data[o + 1]; sb[b] += data[o + 2];
  }
  const bins = [];
  for (let b = 0; b < BINS; b++) if (cnt[b]) bins.push(b);
  const nB = bins.length;
  if (nB === 0) {
    return {
      labels: new Int32Array(N),
      palette: [{ r: 0, g: 0, b: 0, a: 255 }],
      dominantHex: '#000000',
      bins: 0,
    };
  }
  const br = new Float64Array(nB), bg = new Float64Array(nB), bb = new Float64Array(nB), bw = new Float64Array(nB);
  for (let j = 0; j < nB; j++) {
    const b = bins[j];
    bw[j] = cnt[b];
    br[j] = sr[b] / cnt[b];
    bg[j] = sg[b] / cnt[b];
    bb[j] = sb[b] / cnt[b];
  }

  // ② k-means++ 初始化（按桶权重抽中心，确定性 PRNG）
  const rnd = mulberry32(20261226);
  const effK = Math.min(k, nB);
  const pal = new Float64Array(effK * 3);
  const d2 = new Float64Array(nB).fill(Infinity);
  let totW = 0;
  for (let j = 0; j < nB; j++) totW += bw[j];
  {
    let acc = 0, pick = 0;
    const r0 = rnd() * totW;
    for (let j = 0; j < nB; j++) { acc += bw[j]; if (acc >= r0) { pick = j; break; } }
    pal[0] = br[pick]; pal[1] = bg[pick]; pal[2] = bb[pick];
  }
  for (let c = 1; c < effK; c++) {
    const cr = pal[(c - 1) * 3], cg = pal[(c - 1) * 3 + 1], cb = pal[(c - 1) * 3 + 2];
    let sum = 0;
    for (let j = 0; j < nB; j++) {
      const dr = br[j] - cr, dg = bg[j] - cg, db = bb[j] - cb;
      const d = dr * dr + dg * dg + db * db;
      if (d < d2[j]) d2[j] = d;
      sum += d2[j] * bw[j];
    }
    const target = rnd() * sum;
    let a = 0, pick = nB - 1;
    for (let j = 0; j < nB; j++) { a += d2[j] * bw[j]; if (a >= target) { pick = j; break; } }
    pal[c * 3] = br[pick]; pal[c * 3 + 1] = bg[pick]; pal[c * 3 + 2] = bb[pick];
  }

  // ③ 迭代：L1 分配 + 加权 mean 更新
  const assign = new Int32Array(nB);
  for (let it = 0; it < iters; it++) {
    for (let j = 0; j < nB; j++) {
      const r = br[j], g = bg[j], b = bb[j];
      let best = 0, bd = Infinity;
      for (let c = 0; c < effK; c++) {
        const d = Math.abs(r - pal[c * 3]) + Math.abs(g - pal[c * 3 + 1]) + Math.abs(b - pal[c * 3 + 2]);
        if (d < bd) { bd = d; best = c; }
      }
      assign[j] = best;
    }
    const ar = new Float64Array(effK), ag = new Float64Array(effK), ab = new Float64Array(effK), aw = new Float64Array(effK);
    for (let j = 0; j < nB; j++) {
      const c = assign[j];
      ar[c] += br[j] * bw[j]; ag[c] += bg[j] * bw[j]; ab[c] += bb[j] * bw[j]; aw[c] += bw[j];
    }
    for (let c = 0; c < effK; c++) {
      if (aw[c] > 0) { pal[c * 3] = ar[c] / aw[c]; pal[c * 3 + 1] = ag[c] / aw[c]; pal[c * 3 + 2] = ab[c] / aw[c]; }
    }
  }
  const palette = Array.from({ length: effK }, (_, c) => ({
    r: Math.round(pal[c * 3]), g: Math.round(pal[c * 3 + 1]), b: Math.round(pal[c * 3 + 2]), a: 255,
  }));

  // ④ 建 lutBits 位 LUT（桶中心取 (v << sh) + 半格），逐像素映射到色号
  const LS = 1 << lutBits;
  const LUT = new Int32Array(LS * LS * LS);
  const pr = palette.map((c) => c.r), pg = palette.map((c) => c.g), pb = palette.map((c) => c.b);
  const sh = 8 - lutBits;
  const half = sh > 0 ? 1 << (sh - 1) : 0;
  for (let r = 0; r < LS; r++) {
    const cr = (r << sh) + half;
    for (let g = 0; g < LS; g++) {
      const cg = (g << sh) + half;
      for (let b = 0; b < LS; b++) {
        const cb = (b << sh) + half;
        let best = 0, bd = Infinity;
        for (let c = 0; c < effK; c++) {
          const d = Math.abs(cr - pr[c]) + Math.abs(cg - pg[c]) + Math.abs(cb - pb[c]);
          if (d < bd) { bd = d; best = c; }
        }
        LUT[(r << (lutBits * 2)) | (g << lutBits) | b] = best;
      }
    }
  }
  const labels = new Int32Array(N);
  for (let i = 0; i < N; i++) {
    const o = i * 4;
    labels[i] = LUT[((data[o] >> sh) << (lutBits * 2)) | ((data[o + 1] >> sh) << lutBits) | (data[o + 2] >> sh)];
  }

  // ⑤ 主色：像素数最多的调色板色
  const areaOf = new Uint32Array(effK);
  for (let i = 0; i < N; i++) areaOf[labels[i]]++;
  let bk = 0, bn = -1;
  for (let c = 0; c < effK; c++) if (areaOf[c] > bn) { bn = areaOf[c]; bk = c; }
  const dominantHex = rgbHex(palette[bk].r, palette[bk].g, palette[bk].b);

  return { labels, palette, dominantHex, bins: nB };
}

/** 旧版全像素 k-means++ 调色板（保留导出以兼容测试与旧实验脚本，主流程已改用 histQuantize） */
export function buildKMeansPalette(imgd, k = 256) {
  const { width, height, data } = imgd;
  const step = Math.max(2, Math.min(4, Math.round(Math.sqrt((width * height) / 600000))));
  const px = [];
  for (let y = 0; y < height; y += step) {
    const x0 = (y / step) % 2;
    for (let x = x0; x < width; x += step) {
      const i = (y * width + x) * 4;
      if (data[i + 3] < 8) continue;
      px.push(data[i], data[i + 1], data[i + 2]);
    }
  }
  const n = px.length / 3;
  const rnd = mulberry32(20261220);
  const d2 = new Float64Array(n).fill(Infinity);
  const centers = [];
  const first = Math.floor(rnd() * n);
  centers.push([px[first * 3], px[first * 3 + 1], px[first * 3 + 2]]);
  for (let c = 1; c < k; c++) {
    const [cr, cg, cb] = centers[centers.length - 1];
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const dr = px[i * 3] - cr, dg = px[i * 3 + 1] - cg, db = px[i * 3 + 2] - cb;
      const d = dr * dr + dg * dg + db * db;
      if (d < d2[i]) d2[i] = d;
      sum += d2[i];
    }
    const target = rnd() * sum;
    let acc = 0, pick = n - 1;
    for (let i = 0; i < n; i++) { acc += d2[i]; if (acc >= target) { pick = i; break; } }
    centers.push([px[pick * 3], px[pick * 3 + 1], px[pick * 3 + 2]]);
  }
  const pal = centers.map(([r, g, b]) => ({ r, g, b, a: 255 }));
  const cnt = new Map();
  for (let i = 0; i < n; i++) {
    const key = ((px[i * 3] >> 4) << 8) | ((px[i * 3 + 1] >> 4) << 4) | (px[i * 3 + 2] >> 4);
    cnt.set(key, (cnt.get(key) || 0) + 1);
  }
  let bk = 0, bn = -1;
  for (const [key, v] of cnt) if (v > bn) { bn = v; bk = key; }
  const dominantHex = rgbHex(((bk >> 8) & 15) * 17 + 8, ((bk >> 4) & 15) * 17 + 8, (bk & 15) * 17 + 8);
  return { pal, dominantHex };
}

/** 4-连通分量提取（栈式 flood-fill，同色相邻像素聚为一个连通分量） */
export function extractComponents(labels, W, H) {
  const N = W * H;
  const visited = new Uint8Array(N);
  const stack = new Int32Array(N);
  const comps = [];
  const dx4 = [1, -1, 0, 0], dy4 = [0, 0, 1, -1];
  for (let sy = 0; sy < H; sy++) {
    for (let sx = 0; sx < W; sx++) {
      const idx0 = sy * W + sx;
      if (visited[idx0]) continue;
      const color = labels[idx0];
      let sp = 0;
      stack[sp++] = idx0;
      visited[idx0] = 1;
      const pixels = [];
      while (sp > 0) {
        const cur = stack[--sp];
        pixels.push(cur);
        const cy = (cur / W) | 0, cxx = cur - cy * W;
        for (let k = 0; k < 4; k++) {
          const nx = cxx + dx4[k], ny = cy + dy4[k];
          if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
          const ni = ny * W + nx;
          if (!visited[ni] && labels[ni] === color) { visited[ni] = 1; stack[sp++] = ni; }
        }
      }
      comps.push({ pixels: Int32Array.from(pixels), color, area: pixels.length });
    }
  }
  return comps;
}

/** 把像素数 < minArea 的碎块并入邻色（minArea<=1 时原样返回） */
export function mergeSmall(labels, comps, W, H, minArea) {
  if (!(minArea > 1)) return comps;
  const dx4 = [1, -1, 0, 0], dy4 = [0, 0, 1, -1];
  const order = comps.map((c, i) => i).sort((a, b) => comps[a].area - comps[b].area);
  for (const ci of order) {
    const comp = comps[ci];
    if (comp.area >= minArea) break;
    const colorCount = new Map();
    for (const pi of comp.pixels) {
      const py = (pi / W) | 0, px = pi - py * W;
      for (let k = 0; k < 4; k++) {
        const nx = px + dx4[k], ny = py + dy4[k];
        if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
        const ni = ny * W + nx;
        if (labels[ni] === comp.color) continue;
        colorCount.set(labels[ni], (colorCount.get(labels[ni]) || 0) + 1);
      }
    }
    let bestColor = comp.color, bestCount = 0;
    for (const [c, n] of colorCount) if (n > bestCount) { bestCount = n; bestColor = c; }
    if (bestCount > 0) for (const pi of comp.pixels) labels[pi] = bestColor;
  }
  return extractComponents(labels, W, H);
}

/**
 * 像素边界环提取 + 共线压缩（v11/v12 核心）。
 * 对每个连通分量，找与异色相邻的像素边，沿有向边走环（直行优先），删共线点，得整数坐标路径。
 * @returns {Array<{fill:number, area:number, d:string}>} fill 为调色板色号
 */
export function pixelBoundaryShapes(comps, labels, W, H) {
  const dirIdx = (dx, dy) => (dx === 1 ? 0 : dx === -1 ? 2 : dy === 1 ? 1 : 3);
  const PRIO = [1, 0, 3, 2];
  const shapes = [];
  for (const comp of comps) {
    const color = comp.color;
    const edges = [];
    const emap = new Map();
    const inR = (x, y) => x >= 0 && x < W && y >= 0 && y < H && labels[y * W + x] === color;
    const addEdge = (sx2, sy2, ex, ey, dx, dy) => {
      const ei = edges.length;
      edges.push({ sx: sx2, sy: sy2, ex, ey, dx, dy });
      const k2 = sx2 * (H + 1) + sy2;
      let list = emap.get(k2);
      if (!list) { list = []; emap.set(k2, list); }
      list.push(ei);
    };
    for (const pi of comp.pixels) {
      const py = (pi / W) | 0, px = pi - py * W;
      if (!inR(px, py - 1)) addEdge(px, py, px + 1, py, 1, 0);
      if (!inR(px + 1, py)) addEdge(px + 1, py, px + 1, py + 1, 0, 1);
      if (!inR(px, py + 1)) addEdge(px + 1, py + 1, px, py + 1, -1, 0);
      if (!inR(px - 1, py)) addEdge(px, py + 1, px, py, 0, -1);
    }
    const used = new Uint8Array(edges.length);
    const pick = (list, inDx, inDy) => {
      if (!list || !list.length) return null;
      const inD = dirIdx(inDx, inDy);
      let best = -1, bestP = 9;
      for (const ei of list) {
        if (used[ei]) continue;
        const e = edges[ei];
        const turn = (dirIdx(e.dx, e.dy) - inD + 4) % 4;
        const pr = PRIO.indexOf(turn);
        if (pr < bestP) { bestP = pr; best = ei; }
      }
      return best === -1 ? null : best;
    };
    let d = '';
    for (let ei = 0; ei < edges.length; ei++) {
      if (used[ei]) continue;
      let cur = ei;
      const ring = [];
      while (cur != null && !used[cur]) {
        used[cur] = 1;
        const e = edges[cur];
        ring.push(e.sx, e.sy);
        cur = pick(emap.get(e.ex * (H + 1) + e.ey), e.dx, e.dy);
      }
      if (ring.length < 6) continue;
      const pts = [];
      const nPts = ring.length / 2;
      for (let i = 0; i < nPts; i++) {
        const px = ring[(i - 1 + nPts) % nPts * 2], py = ring[(i - 1 + nPts) % nPts * 2 + 1];
        const cx2 = ring[i * 2], cy2 = ring[i * 2 + 1];
        const nx = ring[((i + 1) % nPts) * 2], ny = ring[((i + 1) % nPts) * 2 + 1];
        const cross = (cx2 - px) * (ny - cy2) - (cy2 - py) * (nx - cx2);
        if (cross !== 0) pts.push(cx2, cy2);
      }
      if (pts.length < 6) continue;
      // v12 紧凑编码：起点用绝对 M，后续拐点用相对 h/v（正交边界相邻拐点必为水平或垂直段），
      // 免去每点一个 L 和绝对坐标，NDJSON 体积约为原来的 1/3。
      d += `M${pts[0]} ${pts[1]}`;
      let ppx = pts[0], ppy = pts[1];
      for (let i = 2; i < pts.length; i += 2) {
        const x = pts[i], y = pts[i + 1];
        const dx = x - ppx, dy = y - ppy;
        if (dx !== 0 && dy === 0) d += `h${dx}`;
        else if (dy !== 0 && dx === 0) d += `v${dy}`;
        else if (dx !== 0 || dy !== 0) d += `l${dx} ${dy}`;
        ppx = x; ppy = y;
      }
      d += 'Z';
    }
    if (d) shapes.push({ fill: color, area: comp.area, d });
  }
  return shapes;
}

/**
 * 量化 + 平铺矢量化，把每色合并后的形状以 NDJSON 追加写入 fd（每色一行 {d, fill}）。
 * @returns {{count:number, colors:number, bytes:number, palette:number, quantMs:number, vectorMs:number, dominantHex:string}}
 */
export function vectorizeToNdjson(fd, workImageData, opts, log = () => {}) {
  const t0 = Date.now();
  const W = workImageData.width, H = workImageData.height;

  // ① 直方图 k-means 量化 + LUT 映射
  const tq = Date.now();
  const q = histQuantize(workImageData, opts.colors, { iters: opts.quantCycles, lutBits: 6 });
  const quantMs = Date.now() - tq;
  log(`颜色量化 ${quantMs}ms，直方图 ${q.bins} 桶，调色板 ${q.palette.length} 色`);

  // ② 连通分量（+ 可选碎块并入邻色）
  let comps = extractComponents(q.labels, W, H);
  const compCount = comps.length;
  if (opts.minArea > 1) comps = mergeSmall(q.labels, comps, W, H, opts.minArea);

  // ③ 像素边界环 → 共线压缩
  const shapes = pixelBoundaryShapes(comps, q.labels, W, H);

  // ④ 同色合并：同色连通分量的所有环并成一条 d（evenodd 天然处理嵌套孔洞）
  const byColor = new Map();
  for (const s of shapes) {
    const g = byColor.get(s.fill);
    if (g) { g.d += s.d; g.area += s.area; } else byColor.set(s.fill, { fill: s.fill, area: s.area, d: s.d });
  }
  // 大面积先画（与旧版层序一致；不同色在像素网格上互斥，层序只影响抗锯齿边缘）
  const drawList = [...byColor.values()].sort((a, b) => b.area - a.area);

  let total = 0;
  const usedFills = new Set();
  for (const s of drawList) {
    const p = q.palette[s.fill];
    const fill = rgbHex(p.r, p.g, p.b);
    fs.writeSync(fd, JSON.stringify({ d: s.d, fill }) + '\n');
    total++; usedFills.add(fill);
  }

  const bytes = fs.fstatSync(fd).size;
  const vectorMs = Date.now() - t0 - quantMs;
  log(`流式矢量化 ${W}×${H}：${vectorMs}ms，连通分量 ${compCount} 个，路径 ${total} 条，颜色 ${usedFills.size} 种，NDJSON ${(bytes / 1048576).toFixed(1)}MB`);
  return { count: total, colors: usedFills.size, bytes, palette: q.palette.length, quantMs, vectorMs, dominantHex: q.dominantHex };
}

/** 从 NDJSON 逐行读形状（生成器，避免一次性建全量数组） */
export function* readShapes(file, chunkSize = 1 << 20) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(chunkSize);
    let tail = '';
    let n;
    while ((n = fs.readSync(fd, buf, 0, chunkSize, null)) > 0) {
      const text = tail + buf.toString('utf8', 0, n);
      const lines = text.split('\n');
      tail = lines.pop();
      for (const line of lines) {
        if (line) yield JSON.parse(line);
      }
    }
    if (tail.trim()) yield JSON.parse(tail);
  } finally {
    fs.closeSync(fd);
  }
}

/** 读图 → ImageData */
export async function loadImageData(srcFile) {
  const img = await loadImage(fs.readFileSync(srcFile));
  const cv = createCanvas(img.width, img.height);
  const cx = cv.getContext('2d');
  cx.drawImage(img, 0, 0);
  return { imageData: cx.getImageData(0, 0, img.width, img.height), width: img.width, height: img.height };
}

/** 参数归一化：合并 DEFAULTS 与调用方传入值 */
export function normalizeOptions(o = {}) {
  const n = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) {
    if (o[k] != null && Number.isFinite(+o[k])) n[k] = +o[k];
  }
  n.colors = Math.max(2, Math.min(4096, n.colors));
  n.quantCycles = Math.max(0, Math.min(16, n.quantCycles));
  n.median = Math.max(0, n.median);
  n.minArea = Math.max(0, n.minArea);
  n.strokeMin = Math.max(0, n.strokeMin);
  n.gcEvery = Math.max(1, n.gcEvery);
  return n;
}

/** 缓存键：源图内容 + 全部影响矢量化的参数 + 算法版本 */
export function cacheKeyFor(srcFile, n) {
  return crypto.createHash('sha1')
    .update(fs.readFileSync(srcFile))
    .update(JSON.stringify({
      colors: n.colors, quantCycles: n.quantCycles, median: n.median, minArea: n.minArea,
    }))
    .update(VECTOR_VERSION)
    .digest('hex').slice(0, 16);
}

/**
 * 一站式矢量化：读图 → 滤波 → 量化 → 平铺写 NDJSON + meta。
 * @param {string} srcFile 源图路径
 * @param {string} cacheDir 缓存目录
 * @param {object} rawOpts 参数（见 DEFAULTS）
 * @param {{log?:Function, reuseCache?:boolean, force?:boolean}} io
 * @returns {Promise<{cacheFile:string, metaFile:string, W:number, H:number, shapes:number, colors:number, mae:number, cached:boolean, dominantHex:string}>}
 */
export async function vectorizeImage(srcFile, cacheDir, rawOpts = {}, io = {}) {
  const log = io.log || (() => {});
  const n = normalizeOptions(rawOpts);
  const key = cacheKeyFor(srcFile, n);
  const cacheFile = path.join(cacheDir, key + '.json');
  const metaFile = path.join(cacheDir, key + '.meta.json');

  const { imageData, width: W, height: H } = await loadImageData(srcFile);
  log(`读图 ${W}×${H}`);

  // 缓存命中
  if (io.reuseCache !== false && !io.force && fs.existsSync(cacheFile) && fs.existsSync(metaFile)) {
    try {
      const m = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      if (m.version === VECTOR_VERSION && m.W === W && m.H === H && m.shapes > 0) {
        log(`缓存命中：${cacheFile}（${(fs.statSync(cacheFile).size / 1048576).toFixed(1)} MB，${m.shapes} 个形状）`);
        return { cacheFile, metaFile, W, H, shapes: m.shapes, colors: m.colors, mae: m.mae, cached: true, dominantHex: m.dominantHex };
      }
      log('缓存格式/尺寸不匹配，重新矢量化');
    } catch (err) {
      log(`缓存损坏，重新矢量化（${err.message}）`);
    }
  }

  // 中值滤波（v12 默认关闭）
  const work = n.median >= 3 ? medianFilter(imageData, n.median) : imageData;
  if (n.median >= 3) log(`中值滤波 ${n.median}×${n.median} 已应用（抹平抗锯齿过渡带，抑制碎块）`);

  // 流式矢量化
  fs.mkdirSync(cacheDir, { recursive: true });
  const tmp = cacheFile + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  let stat;
  try {
    stat = vectorizeToNdjson(fd, work, n, log);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, cacheFile);

  fs.writeFileSync(metaFile, JSON.stringify({
    version: VECTOR_VERSION, W, H, shapes: stat.count, colors: stat.colors,
    palette: stat.palette, dominantHex: stat.dominantHex, params: n,
  }));
  log(`缓存写入 ${cacheFile}（${(stat.bytes / 1048576).toFixed(1)} MB，${stat.count} 个形状）`);

  return {
    cacheFile, metaFile, W, H,
    shapes: stat.count, colors: stat.colors,
    cached: false, dominantHex: stat.dominantHex,
  };
}

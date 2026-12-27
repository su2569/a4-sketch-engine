// sketch-engine.js — Node.js A4 素描引擎
// 依据《Node.js A4 素描引擎技术文档 v1.0》实现（ESM，依赖 @napi-rs/canvas）
// 实现偏差见 README.md「与原设计的差异」一节

import { createCanvas, Path2D, Image as NapiImage } from '@napi-rs/canvas';
import pathModule from 'path';
import os from 'os';
import crypto from 'crypto';
import zlib from 'zlib';
import { execFileSync } from 'node:child_process';
import fs from 'fs';
import { parseSVG } from './svg-io.js';
import { gpuRenderPNG } from './gpu-renderer.js';

/**
 * CPU→GPU 精度边界：CPU 侧坐标全程是 JS number（IEEE 754 binary64 双精度），
 * 不取整、不降精度；只有在把几何/顶点提交给 GPU（WebGL/WebGPU）前才用
 * Math.fround 收窄成单精度 float32（对应 Float32Array）。
 */
export function f32(v) {
  return Math.fround(v);
}

/** 把一组双精度数值批量收窄为 Float32Array（上传 GPU 顶点缓冲用） */
export function toFloat32Array(values) {
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i++) out[i] = Math.fround(values[i]);
  return out;
}

const MM = 25.4;

/** 常用纸张尺寸（mm，纵向） */
const PAPERS = {
  A3: [297, 420], A4: [210, 297], A5: [148, 210], A6: [105, 148], letter: [215.9, 279.4],
};
/**
 * 归一化底色：接受 #RGB / #RGBA / #RRGGBB / #RRGGBBAA 以及 CSS 颜色名、rgb()/rgba()。
 * 8 位 hex 的最后两位是 alpha（00 全透明，ff 不透明）。
 * @returns {string} 可直接赋给 fillStyle 的颜色
 */
function normalizeBackground(color) {
  if (color == null || color === '') return '#ffffff';
  if (typeof color !== 'string') throw new Error(`底色格式不支持: ${color}`);
  const c = color.trim();
  if (c === 'transparent') return '#00000000';
  if (/^#[0-9a-f]{3}$/i.test(c) || /^#[0-9a-f]{4}$/i.test(c) ||
      /^#[0-9a-f]{6}$/i.test(c) || /^#[0-9a-f]{8}$/i.test(c)) return c;
  if (/^(rgb|rgba|hsl|hsla)\(/i.test(c)) return c;
  if (/^[a-z]+$/i.test(c)) return c; // 颜色名：white、transparent 等
  throw new Error(`底色必须是 3 / 4 / 6 / 8 位 16 进制（如 #ffffff 或 #ffffff80）: ${color}`);
}

/** #rgb / #rrggbb → [r,g,b]，其他写法返回 null */
function parseHexRgb(c) {
  if (typeof c !== 'string') return null;
  const m = c.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((x) => x + x).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** 长度单位换算：1 单位 = 多少像素 */
function unitToPx(value, unit, dpi) {
  switch (String(unit || 'px').toLowerCase()) {
    case 'mm': return (value / MM) * dpi;
    case 'cm': return (value / 2.54) * dpi;
    case 'in': case 'inch': return value * dpi;
    case 'pt': return (value / 72) * dpi;
    default: return value;
  }
}

/* ==================== 工具函数 ==================== */

const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function cubic(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
  };
}

function quad(p0, p1, p2, t) {
  const u = 1 - t;
  return {
    x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
    y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
  };
}

/** Catmull-Rom，一维标量形式（与文档一致） */
function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t,
    t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/* ==================== 颜色 / 渐变 工具函数 ==================== */

/**
 * 把颜色描述解析成可直接赋给 fillStyle/strokeStyle 的值。
 * 支持：
 *   - 字符串 '#rgb' / '#rrggbb' / CSS 颜色名 / rgb() → 原样返回
 *   - 线性渐变 {type:'linear', from:{x,y}, to:{x,y}, stops:[[t,color],...]}
 *   - 径向渐变 {type:'radial', from:{x,y}, r0, to:{x,y}, r1, stops:[...]}
 *   - 也接受别名 gradient:'linear'|'radial' 与 coords（'p0p1' 用笔迹首尾点）
 * @param {object} ctx 用于创建渐变的目标上下文
 * @param {string|object} spec 颜色描述
 * @param {object} bb 可选包围盒 {minX,minY,maxX,maxY}，用于 percentages 坐标
 */
function parseColor(ctx, spec, bb) {
  if (spec == null) return '#2b2b2b';
  if (typeof spec === 'string') return spec;
  const type = spec.type || spec.gradient;
  const stops = spec.stops || [];
  // absolute:true 表示坐标已是目标画布绝对像素（SVG 导入的渐变），跳过 0~1 相对映射
  const mapBb = spec.absolute === true ? null : bb;
  const pt = (v, fx, fy) => {
    if (!v) return { x: fx, y: fy };
    // 支持 0~1 相对坐标（相对 bb）
    const px = v.x != null ? v.x : (Array.isArray(v) ? v[0] : 0);
    const py = v.y != null ? v.y : (Array.isArray(v) ? v[1] : 0);
    const rel = (n, lo, hi) => (n >= 0 && n <= 1 ? lo + (hi - lo) * n : n);
    if (mapBb) return { x: rel(px, mapBb.minX, mapBb.maxX), y: rel(py, mapBb.minY, mapBb.maxY) };
    return { x: px, y: py };
  };
  let g;
  if (type === 'linear') {
    const a = pt(spec.from || spec.p0, bb ? bb.minX : 0, bb ? bb.minY : 0);
    const b = pt(spec.to || spec.p1, bb ? bb.maxX : 1, bb ? bb.maxY : 1);
    g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  } else if (type === 'radial') {
    const a = pt(spec.from || spec.center, bb ? (bb.minX + bb.maxX) / 2 : 0.5, bb ? (bb.minY + bb.maxY) / 2 : 0.5);
    const b = pt(spec.to || spec.center, bb ? (bb.minX + bb.maxX) / 2 : 0.5, bb ? (bb.minY + bb.maxY) / 2 : 0.5);
    g = ctx.createRadialGradient(a.x, a.y, spec.r0 || 0, b.x, b.y, spec.r1 || 1);
  } else {
    return spec.color || '#2b2b2b';
  }
  for (const [t, col] of stops) g.addColorStop(clamp(t, 0, 1), col);
  if (!stops.length) {
    g.addColorStop(0, spec.c0 || '#ffffff');
    g.addColorStop(1, spec.c1 || '#000000');
  }
  return g;
}

/** 判断颜色描述是否为渐变 */
function isGradient(spec) {
  return !!spec && typeof spec === 'object' && (spec.type === 'linear' || spec.type === 'radial' || spec.gradient === 'linear' || spec.gradient === 'radial');
}

/** 由 bbox 求一条对角线的端点（渐变默认沿此方向） */
function bboxDiagonal(bb) {
  return { minX: bb.minX, minY: bb.minY, maxX: bb.maxX, maxY: bb.maxY };
}

/* ==================== 曲线拟合 / 抗锯齿 工具函数 ==================== */

/**
 * Centripetal Catmull-Rom 求值（Barry-Goldman 金字塔式）。
 * alpha=0 uniform、0.5 centripetal（避免尖点/自交，白板笔迹常用）、1 chordal。
 * t∈[0,1] 映射到节点区间 [t1,t2]，只绘制 p1→p2 段。
 */
function catmullRomAt(p0, p1, p2, p3, t, alpha = 0.5) {
  const dist = (a, b) => {
    const dx = b.x - a.x, dy = b.y - a.y;
    return Math.pow(Math.sqrt(dx * dx + dy * dy) || 1e-6, alpha);
  };
  const t0 = 0;
  const t1 = t0 + dist(p0, p1);
  const t2 = t1 + dist(p1, p2);
  const t3 = t2 + dist(p2, p3);
  const tt = t1 + (t2 - t1) * clamp(t, 0, 1);
  const mix = (a, b, ta, tb, x) => {
    const f = tb > ta ? (x - ta) / (tb - ta) : 0;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
  };
  const A1 = mix(p0, p1, t0, t1, tt);
  const A2 = mix(p1, p2, t1, t2, tt);
  const A3 = mix(p2, p3, t2, t3, tt);
  const B1 = mix(A1, A2, t0, t2, tt);
  const B2 = mix(A2, A3, t1, t3, tt);
  return mix(B1, B2, t1, t2, tt);
}

/** Ramer-Douglas-Peucker 折线抽稀：保留形状、去掉冗余点 */
function rdpSimplify(points, eps) {
  if (points.length < 3 || eps <= 0) return points.slice();
  const a = points[0], b = points[points.length - 1];
  const dx = b.x - a.x, dy = b.y - a.y;
  const L = Math.hypot(dx, dy) || 1e-6;
  let maxD = 0, maxI = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const d = Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / L;
    if (d > maxD) { maxD = d; maxI = i; }
  }
  if (maxD > eps) {
    const left = rdpSimplify(points.slice(0, maxI + 1), eps);
    const right = rdpSimplify(points.slice(maxI), eps);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

/** 移动平均低通：抹掉手写抖动，端点保持不动 */
function smoothPoints(pts, iters = 1) {
  let p = pts;
  for (let k = 0; k < iters; k++) {
    const q = [p[0]];
    for (let i = 1; i < p.length - 1; i++) {
      q.push({
        x: (p[i - 1].x + 2 * p[i].x + p[i + 1].x) / 4,
        y: (p[i - 1].y + 2 * p[i].y + p[i + 1].y) / 4,
      });
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  return p;
}

/**
 * FXAA-lite 后处理（游戏常用快速近似抗锯齿的 JS 移植）。
 * 基于亮度梯度判定边缘，沿边缘方向做 3-tap 混合，平滑阶梯锯齿；
 * 非边缘像素原样保留。纯像素操作，不改动尺寸。
 */
function fxaaFilter(data, W, H) {
  const out = new Uint8ClampedArray(data.length);
  const li = (x, y) => (Math.max(0, Math.min(H - 1, y)) * W + Math.max(0, Math.min(W - 1, x))) * 4;
  const luma = (i) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  const EDGE_MIN = 12 / 255;   // 绝对亮度差阈值
  const EDGE_REL = 0.10;       // 相对亮度差阈值
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const lc = luma(i);
      const ln = luma(li(x, y - 1)), ls = luma(li(x, y + 1));
      const lw = luma(li(x - 1, y)), le = luma(li(x + 1, y));
      const lmin = Math.min(lc, ln, ls, lw, le);
      const lmax = Math.max(lc, ln, ls, lw, le);
      const range = lmax - lmin;
      // 非边缘：直接拷贝
      if (range < Math.max(EDGE_MIN, lmax * EDGE_REL)) {
        out[i] = data[i]; out[i + 1] = data[i + 1]; out[i + 2] = data[i + 2]; out[i + 3] = data[i + 3];
        continue;
      }
      // 梯度方向：水平 or 垂直
      const gx = Math.abs(le - lw), gy = Math.abs(ls - ln);
      const horizontal = gx >= gy;
      // 沿边缘方向取两侧邻居做 3-tap 混合（水平边沿 x 方向，垂直边沿 y 方向）
      let iA, iB;
      if (horizontal) { iA = li(x - 1, y); iB = li(x + 1, y); }
      else { iA = li(x, y - 1); iB = li(x, y + 1); }
      const blend = 0.25;
      for (let c = 0; c < 3; c++) {
        out[i + c] = data[i + c] * (1 - 2 * blend) + (data[iA + c] + data[iB + c]) * blend;
      }
      out[i + 3] = data[i + 3];
    }
  }
  return out;
}

/* ==================== 流式 PNG 写出（高分辨率分块导出） ==================== */

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'latin1');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

/**
 * 流式 PNG 写入器：按分片（band）增量喂入 RGBA 像素并逐个 IDAT 落盘，
 * 全程只占用一个分片的原始像素内存，不需要把整幅大图拼进内存再编码。
 * 复用同一个 zlib deflate 流（PNG 的多个 IDAT 必须属于同一条 zlib 数据流）。
 */
class PngStreamWriter {
  constructor(fd, width, height) {
    this.fd = fd;
    this.width = width;
    this.height = height;
    this.pending = [];
    this.pendingBytes = 0;
    this.failed = null;
    this.closed = false;
    this.deflate = zlib.createDeflate({ level: 6 });
    this.deflate.on('data', (chunk) => {
      this.pending.push(chunk);
      this.pendingBytes += chunk.length;
      if (this.pendingBytes >= 65536) this._flushIdat();
    });
    this.deflate.on('error', (e) => { this.failed = e; });
    this._write(PNG_SIG);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;  // 位深 8
    ihdr[9] = 6;  // 颜色类型 RGBA
    ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    this._write(pngChunk('IHDR', ihdr));
  }

  _write(buf) {
    let off = 0;
    while (off < buf.length) off += fs.writeSync(this.fd, buf, off, buf.length - off);
  }

  _flushIdat() {
    if (!this.pendingBytes) return;
    const data = Buffer.concat(this.pending, this.pendingBytes);
    this.pending = [];
    this.pendingBytes = 0;
    this._write(pngChunk('IDAT', data));
  }

  /** 写入一个分片的 RGBA 像素（每行前补 filter=0 字节） */
  async writeBand(rgba, bandW, bandH) {
    const stride = bandW * 4;
    const raw = Buffer.allocUnsafe((stride + 1) * bandH);
    const src = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    for (let y = 0; y < bandH; y++) {
      const o = y * (stride + 1);
      raw[o] = 0;
      src.copy(raw, o + 1, y * stride, (y + 1) * stride);
    }
    const ok = this.deflate.write(raw);
    if (!ok) await new Promise((res) => this.deflate.once('drain', res));
    if (this.failed) throw this.failed;
  }

  async end() {
    await new Promise((res, rej) => {
      if (this.failed) { rej(this.failed); return; }
      this.deflate.once('error', rej);
      this.deflate.once('end', res);
      this.deflate.end();
    });
    this._flushIdat();
    this._write(pngChunk('IEND', Buffer.alloc(0)));
    fs.closeSync(this.fd);
    this.closed = true;
  }

  abort() {
    try { this.deflate.destroy(); } catch { /* ignore */ }
    if (!this.closed) { try { fs.closeSync(this.fd); } catch { /* ignore */ } this.closed = true; }
  }
}

/* ==================== 并查集 ==================== */

class DSU {
  constructor(n) {
    this.p = Array.from({ length: n }, (_, i) => i);
  }
  find(x) {
    while (this.p[x] !== x) {
      this.p[x] = this.p[this.p[x]];
      x = this.p[x];
    }
    return x;
  }
  union(a, b) {
    const ra = this.find(a),
      rb = this.find(b);
    if (ra !== rb) this.p[ra] = rb;
  }
  groups() {
    const m = new Map();
    for (let i = 0; i < this.p.length; i++) {
      const r = this.find(i);
      if (!m.has(r)) m.set(r, []);
      m.get(r).push(i);
    }
    return [...m.values()];
  }
}

/* ==================== 形状批量编辑（pen_edit 风格） ==================== */

/** 校验整数位置：必须是 0..limit 的整数 */
function editPosition(value, path, limit) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new Error(`${path} 必须是整数`);
  }
  if (value < 0 || value > limit) throw new Error(`${path} 必须在 0 到 ${limit} 之间`);
  return value;
}

/** 在图层形状列表的 index 处移除 remove 个并插入 inserted，返回新列表 */
function spliceShapeList(list, index, remove, inserted, path) {
  const at = editPosition(index, `${path}.index`, list.length);
  const count = remove === undefined || remove === null ? 0 : editPosition(remove, `${path}.remove`, list.length - at);
  if (count === 0 && inserted.length === 0) throw new Error(`${path} 没有做任何改动：需要 remove 或 operations`);
  return list.slice(0, at).concat(inserted, list.slice(at + count));
}

/** 把 from 处的形状移动到 to 处，返回新列表 */
function moveShapeInList(list, from, to, path) {
  const last = list.length - 1;
  if (last < 0) throw new Error(`${path} 无法移动：当前图层没有形状`);
  const source = editPosition(from, `${path}.from`, last);
  const target = editPosition(to, `${path}.to`, last);
  if (source === target) return list.slice();
  const out = list.slice();
  const moved = out.splice(source, 1)[0];
  out.splice(target, 0, moved);
  return out;
}

/** 校验并预处理一条编辑：{index, remove?, operations?} 或 {from, to} */
function prepareShapeEdit(raw, i, normalize) {
  const path = `edits[${i}]`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${path} 必须是对象`);
  const allowed = ['index', 'remove', 'operations', 'from', 'to'];
  for (const key of Object.keys(raw)) {
    if (!allowed.includes(key)) throw new Error(`${path} 含未知字段 "${key}"`);
  }
  const hasSplice = raw.index !== undefined || raw.remove !== undefined || raw.operations !== undefined;
  const hasMove = raw.from !== undefined || raw.to !== undefined;
  if (hasSplice && hasMove) throw new Error(`${path} 不能混用 index/remove/operations 与 from/to`);
  if (hasMove) {
    if (raw.from === undefined || raw.to === undefined) throw new Error(`${path} 需要同时给出 from 与 to`);
    return { kind: 'move', from: raw.from, to: raw.to };
  }
  if (!hasSplice) throw new Error(`${path} 需要 index（可带 remove/operations）或 from/to`);
  if (raw.index === undefined) throw new Error(`${path} 缺少 index`);
  let inserted = [];
  if (raw.operations !== undefined) {
    if (!Array.isArray(raw.operations)) throw new Error(`${path}.operations 必须是数组`);
    inserted = raw.operations.map((def, k) => {
      if (def === null || typeof def !== 'object' || Array.isArray(def)) throw new Error(`${path}.operations[${k}] 必须是对象`);
      return normalize(def);
    });
  }
  if ((raw.remove === undefined || raw.remove === null || raw.remove === 0) && inserted.length === 0) {
    throw new Error(`${path} 没有做任何改动：需要 remove 或 operations`);
  }
  return { kind: 'splice', index: raw.index, remove: raw.remove, inserted };
}

/* ==================== 主引擎 ==================== */

export class SketchEngine {
  /**
   * 构造画布。兼容两种写法：
   *   new SketchEngine(300)                                    // A4 纵向 300dpi（原样）
   *   new SketchEngine({ width: 800, height: 600 })            // 指定像素尺寸
   *   new SketchEngine({ width: 210, height: 297, unit:'mm' }) // 指定物理尺寸
   *   new SketchEngine({ paper:'A4', dpi:150, landscape:true })
   * @param {number|object} arg dpi 或配置对象
   * @param {object} opts {mode, fixBamboo} 等
   */
  constructor(arg = 300, opts = {}) {
    const cfg = typeof arg === 'number' ? { dpi: arg, ...opts } : { ...(arg || {}), ...opts };
    this.dpi = cfg.dpi || 300;
    /** 默认笔触渲染模式：segment | ribbon | pi | stamp | chain | sketchy | spline */
    this.defaultStrokeMode = cfg.mode || 'segment';
    /** 竹节修复开关：默认开启。segment/spline 模式下把「逐段 stroke + round 帽」改为
     *  「整条合并成一个 Path2D 一次 fill」，段间重叠不再叠加 alpha。
     *  可全局关（new SketchEngine(dpi,{fixBamboo:false}) 或 engine.fixBamboo=false），
     *  也可单条关（addStroke({fixBamboo:false})）。 */
    this.fixBamboo = cfg.fixBamboo !== undefined ? cfg.fixBamboo : true;
    /** 抗锯齿：'none' | 'fxaa' | 'ssaa'（SSAA 倍数见 ssaaFactor）。
     *  fxaa 为后处理（游戏常用），ssaa 为超采样渲染。默认 none 保持既有输出。 */
    this.antialias = cfg.antialias || 'none';
    this.ssaaFactor = cfg.ssaaFactor || 2;

    this.history = [];
    this.maxHistory = 20;
    this._fillCache = new Map(); // blockId -> Path2D
    this._sampleCache = new Map(); // strokeId -> points[]

    this._setupCanvas({ dpi: this.dpi, ...cfg }, false);
  }

  /* ---------- 画布管理 ---------- */

  /**
   * 新建画布（尺寸可指定）。清空当前文档，重置撤销栈。
   *   engine.newCanvas()                                  // 沿用当前 dpi 的 A4
   *   engine.newCanvas({ width: 1200, height: 800 })      // 像素
   *   engine.newCanvas({ width: 100, height: 150, unit:'mm' })
   *   engine.newCanvas({ paper:'A5', dpi:150, landscape:true })
   *   engine.newCanvas({ width: 900, height: 600, background:'#faf7ee' })
   */
  newCanvas(cfg = {}) {
    this._setupCanvas(cfg, false);
    return this;
  }

  /** 调整画布尺寸（保留文档内容，清空缓存与撤销栈） */
  resize(cfg = {}) {
    this._setupCanvas(cfg, true);
    return this;
  }

  /** 换纸色（默认 #ffffff） */
  setBackground(color = '#ffffff') {
    const c = normalizeBackground(color);
    this.doc.meta.background = c;
    const h = c.replace('#', '');
    this.doc.meta.backgroundAlpha = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255
      : h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
    return this;
  }

  /** 清空文档内容，沿用当前画布尺寸与纸色 */
  clear() {
    this.doc.strokes = [];
    this.doc.erasers = [];
    this.doc.blocks = [];
    this.doc.overlays = [];
    this.doc.images = [];
    this.doc.shapes = [];
    this.history = [];
    this._fillCache.clear();
    this._sampleCache.clear();
    return this;
  }

  /** 内部：重建 canvas / ink 与元信息 */
  _setupCanvas(cfg, keepDoc) {
    const dpi = cfg.dpi || this.dpi || 300;
    let w = cfg.width, h = cfg.height, unit = cfg.unit || 'px';
    let paper = cfg.paper || null;
    if (w == null || h == null) {
      const base = PAPERS[paper || 'A4'] || PAPERS.A4;
      const land = cfg.landscape != null ? cfg.landscape : !!cfg.paper && cfg.landscape;
      const mmW = land ? base[1] : base[0];
      const mmH = land ? base[0] : base[1];
      w = cfg.width != null ? cfg.width : mmW;
      h = cfg.height != null ? cfg.height : mmH;
      unit = 'mm';
      paper = paper || 'A4';
    }
    const pw = Math.max(1, Math.round(unitToPx(w, unit, dpi)));
    const ph = Math.max(1, Math.round(unitToPx(h, unit, dpi)));

    this.dpi = dpi;
    this.width = pw;
    this.height = ph;

    // 主画布：纸面 + 纸纹（合成最终结果）
    this.canvas = createCanvas(pw, ph);
    this.ctx = this.canvas.getContext('2d');
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';

    // 离屏画布：墨层（笔迹 / 块底色 / 橡皮都作用在这里）
    this.ink = createCanvas(pw, ph);
    this.inkCtx = this.ink.getContext('2d');
    this.inkCtx.lineCap = 'round';
    this.inkCtx.lineJoin = 'round';

    const bgRaw = cfg.background !== undefined
      ? cfg.background
      : (keepDoc ? this.doc?.meta?.background : null) || '#ffffff';
    const meta = {
      dpi, paper, width: w, height: h, unit, widthPx: pw, heightPx: ph,
      background: normalizeBackground(bgRaw),
      backgroundAlpha: (() => {
        const h = String(bgRaw).replace('#', '');
        if (h.length === 8) return parseInt(h.slice(6, 8), 16) / 255;
        if (h.length === 4) return parseInt(h[3] + h[3], 16) / 255;
        return 1;
      })(),
      version: '1.0',
    };
    if (keepDoc && this.doc) {
      this.doc.meta = { ...this.doc.meta, ...meta, widthPx: pw, heightPx: ph, dpi };
    } else {
      this.doc = { meta, strokes: [], erasers: [], blocks: [], overlays: [], images: [], shapes: [], paper: null };
    }
    this.history = [];
    this._fillCache.clear();
    this._sampleCache.clear();
    return this;
  }

  /** 查询当前画布参数（含像素与物理尺寸） */
  canvasInfo() {
    const m = this.doc.meta || {};
    return {
      widthPx: this.width, heightPx: this.height, dpi: this.dpi,
      width: m.width, height: m.height, unit: m.unit, paper: m.paper,
      background: m.background || '#ffffff',
    };
  }

  static paper(name = 'A4', { dpi = 300, landscape = false } = {}) {
    const base = PAPERS[name] || PAPERS.A4;
    return { width: landscape ? base[1] : base[0], height: landscape ? base[0] : base[1], unit: 'mm', dpi, paper: name, landscape };
  }

  static create(cfg = {}) { return new SketchEngine(cfg); }

  /* ---------- 采样 ---------- */

  _sample(points, shape, t) {
    const len = points.length;
    if (len === 0) return { x: 0, y: 0 };
    if (len === 1) return { x: points[0].x, y: points[0].y };

    // line：两点线性插值
    if (shape === 'line' || len === 2) {
      return {
        x: lerp(points[0].x, points[1].x, t),
        y: lerp(points[0].y, points[1].y, t),
      };
    }
    if (shape === 'quad' || len === 3) return quad(points[0], points[1], points[2], t);
    if (shape === 'cubic' || len === 4) return cubic(points[0], points[1], points[2], points[3], t);

    // free / cr：Catmull-Rom 逐段拼接。
    // 修正点：len 个点应有 len-1 段，原稿按 (n-1) 段迭代导致收不到最后一个控制点。
    const segments = len - 1;
    const f = clamp(t, 0, 1) * segments;
    const i = Math.min(Math.floor(f), segments - 1);
    const lt = f - i;
    const p0 = points[Math.max(i - 1, 0)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(i + 2, len - 1)];
    // cr / catmull：centripetal（α=0.5）参数化，避免稀疏采样点的过冲与自交，
    //  手柄迹拟合（EasiNote 风格）常用。alpha/tension 由 fitCurve 预处理固化到控制点。
    if (shape === 'cr' || shape === 'catmull') {
      const q = catmullRomAt(p0, p1, p2, p3, lt, 0.5);
      return { x: q.x, y: q.y };
    }
    return {
      x: catmull(p0.x, p1.x, p2.x, p3.x, lt),
      y: catmull(p0.y, p1.y, p2.y, p3.y, lt),
    };
  }

  /**
   * 把手写原始点拟合成平滑控制点（EasiNote 风格 pipeline）：
   *   低通降噪 → 张力收缩(可选) → RDP 抽稀 → 交给 shape:'cr' 做 centripetal 插值。
   * 结果可直接作为 stroke.points 使用；预处理已固化，JSON 回放一致。
   * @param {{x,y}[]} raw 原始采样点
   * @param {{smooth?:number, tension?:number, simplify?:number}} opts
   *        smooth   移动平均迭代次数（默认 1），0 关闭
   *        tension  0~1，越小越平直（向邻点中点收缩），默认 1 保留原样
   *        simplify RDP 抽稀容差 px（默认 0 关闭）
   */
  fitCurve(raw, opts = {}) {
    const pts = (raw || []).map((p) => ({ x: p.x, y: p.y }));
    if (pts.length < 2) return pts;
    const smooth = opts.smooth != null ? opts.smooth : 1;
    const tension = opts.tension != null ? clamp(opts.tension, 0, 1) : 1;
    const simplify = opts.simplify != null ? opts.simplify : 0;
    let out = smooth > 0 ? smoothPoints(pts, Math.max(0, Math.round(smooth))) : pts;
    if (tension < 1 && out.length > 2) {
      const t = out;
      out = t.map((p, i) => {
        if (i === 0 || i === t.length - 1) return p;
        const mx = (t[i - 1].x + t[i + 1].x) / 2, my = (t[i - 1].y + t[i + 1].y) / 2;
        return { x: lerp(mx, p.x, tension), y: lerp(my, p.y, tension) };
      });
    }
    if (simplify > 0) out = rdpSimplify(out, simplify);
    return out;
  }

  /** 按参数 t 均匀采样，含端点；free 样条段数随控制点数自适应 */
  _segmentsFor(s) {
    const base = s.segments || 48;
    if (s.shape === 'free' || s.shape === 'cr' || s.shape === 'catmull') {
      const span = Math.max((s.points?.length || 2) - 1, 1);
      return Math.max(base, Math.round(base * span * 0.5));
    }
    return base;
  }

  _polyline(stroke) {
    if (this._sampleCache.has(stroke.id)) return this._sampleCache.get(stroke.id);
    const segs = this._segmentsFor(stroke);
    const pts = [];
    for (let i = 0; i <= segs; i++) pts.push(this._sample(stroke.points, stroke.shape, i / segs));
    this._sampleCache.set(stroke.id, pts);
    return pts;
  }

  /** 某条笔迹在参数 t 处的标称线宽（含笔压调制） */
  _widthAt(stroke, t) {
    const w = stroke.width || [4, 4];
    let v = lerp(w[0], w[1], t);
    const pr = stroke.pressures;
    if (Array.isArray(pr) && pr.length > 1) {
      const f = clamp(t, 0, 1) * (pr.length - 1);
      const i = Math.min(Math.floor(f), pr.length - 2);
      v *= lerp(pr[i], pr[i + 1], f - i);
    }
    return Math.max(v, 0.1);
  }

  _alphaAt(stroke, t) {
    const a = stroke.alpha || [1, 1];
    return clamp(lerp(a[0], a[1], t), 0, 1);
  }

  /* ---------- 包围盒 ---------- */

  _strokeBBox(stroke) {
    const pts = stroke.points || [];
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    if (!isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    const w = stroke.width || [4, 4];
    const pad = Math.max(w[0], w[1]) / 2 + 2;
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }

  /** 若干笔迹的合并包围盒 */
  _strokesBBox(strokes) {
    return strokes.reduce(
      (acc, x) => {
        const bx = this._strokeBBox(x);
        return {
          minX: Math.min(acc.minX, bx.minX), minY: Math.min(acc.minY, bx.minY),
          maxX: Math.max(acc.maxX, bx.maxX), maxY: Math.max(acc.maxY, bx.maxY),
        };
      },
      { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
    );
  }

  _bboxOverlap(a, b, tol = 0) {
    return !(
      a.maxX < b.minX - tol ||
      b.maxX < a.minX - tol ||
      a.maxY < b.minY - tol ||
      b.maxY < a.minY - tol
    );
  }

  /* ---------- 自动分块（包围盒重叠 + 并查集） ---------- */

  /**
   * @param {number} tolerance 相邻判定容差（px），默认 30
   * @param {string} prefix 块 id 前缀
   * @param {{skip?: (s:object)=>boolean, preserveFill?: boolean}} opts
   *        skip: 判定该笔迹不参与分块（如横贯全页的辅助长线）
   *        preserveFill: 按旧块 strokeIds 集合继承填色
   * @returns {object[]} blocks
   */
  autoDetectBlocks(tolerance = 30, prefix = 'B', opts = {}) {
    const { skip, preserveFill = false } = opts;
    const all = this.doc.strokes;
    // 标记为辅助层（assist:true）的笔迹默认不参与分块
    const idx = [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].assist || (skip && skip(all[i]))) continue;
      idx.push(i);
    }

    const boxes = idx.map((i) => this._strokeBBox(all[i]));
    const dsu = new DSU(idx.length);
    for (let a = 0; a < idx.length; a++) {
      for (let b = a + 1; b < idx.length; b++) {
        if (this._bboxOverlap(boxes[a], boxes[b], tolerance)) dsu.union(a, b);
      }
    }

    const oldBySignature = new Map();
    if (preserveFill) {
      for (const old of this.doc.blocks) {
        if (old.fill) oldBySignature.set([...old.strokeIds].sort().join('|'), old);
      }
    }

    const groups = dsu.groups().sort((x, y) => x[0] - y[0]);
    this.doc.blocks = groups.map((members, k) => {
      const strokeIds = members.map((m) => all[idx[m]].id);
      const bbox = members.reduce(
        (acc, m) => {
          const bx = boxes[m];
          return {
            minX: Math.min(acc.minX, bx.minX),
            minY: Math.min(acc.minY, bx.minY),
            maxX: Math.max(acc.maxX, bx.maxX),
            maxY: Math.max(acc.maxY, bx.maxY),
          };
        },
        { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
      );
      const inherit = preserveFill ? oldBySignature.get([...strokeIds].sort().join('|')) : null;
      return {
        id: `${prefix}${k + 1}`,
        strokeIds,
        fill: inherit ? inherit.fill : null,
        fillAlpha: inherit?.fillAlpha ?? 0.35,
        bbox,
      };
    });

    this._fillCache.clear();
    return this.doc.blocks;
  }

  /* ---------- 块级填色 ---------- */

  /** color 传 null 可清除该块底色；填色默认进撤销栈（opts.history=false 可关）
   *  @param {'band'|'hull'|'bbox'} [mode] 填充几何：
   *    band —— 文档原样，沿笔迹轮廓的粗化包围带（只贴线，填不到线间空隙）
   *    hull —— 笔迹采样点的凸包并外扩，能覆盖笔迹之间的区域
   *    bbox —— 块包围盒矩形
   */
  fillBlock(blockId, color, alpha = 0.35, mode, opts = {}) {
    const block = this.doc.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error(`块 ${blockId} 不存在`);
    // 填色纳入撤销栈（原文档 §8 是"填色不入栈"，此处按需求改为可撤销；opts.history=false 可关掉）
    if (opts.history !== false) this._pushHistory();
    // 每块另存一条填色轨迹，支持只回退某个块的填色
    block.fillTrail = block.fillTrail || [];
    block.fillTrail.push({ fill: block.fill ?? null, fillAlpha: block.fillAlpha ?? 0.35, fillMode: block.fillMode ?? 'band', fillPad: block.fillPad ?? null });
    if (block.fillTrail.length > 12) block.fillTrail.shift();
    block.fill = color;
    block.fillAlpha = alpha;
    if (mode) block.fillMode = mode;
    // pad：填色轮廓相对中心线的外扩（负值内缩）。hull 默认 0 = 严格不越出线稿外缘
    if (opts.pad != null) block.fillPad = opts.pad;
    this._invalidateBlock(blockId);
    return this;
  }

  /** 只回退某一块的上一次填色（不影响其他块、不动笔迹） */
  undoFill(blockId) {
    const block = this.doc.blocks.find((b) => b.id === blockId);
    if (!block) throw new Error(`块 ${blockId} 不存在`);
    const prev = (block.fillTrail || []).pop();
    if (!prev) return null;
    block.fill = prev.fill;
    block.fillAlpha = prev.fillAlpha;
    block.fillMode = prev.fillMode;
    if (prev.fillPad == null) delete block.fillPad;
    else block.fillPad = prev.fillPad;
    this._invalidateBlock(blockId);
    return { fill: block.fill, fillAlpha: block.fillAlpha, fillMode: block.fillMode };
  }

  /** 清掉所有块的填色（可被 undo 恢复） */
  clearFills() {
    this._pushHistory();
    const n = this.doc.blocks.filter((b) => b.fill).length;
    for (const b of this.doc.blocks) { b.fill = null; this._invalidateBlock(b.id); }
    return n;
  }

  _invalidateBlock(blockId) {
    for (const k of [...this._fillCache.keys()]) if (k === blockId || k.startsWith(`${blockId}#`)) this._fillCache.delete(k);
  }

  /** Andrew monotone chain 凸包 */
  _convexHull(pts) {
    const p = pts.slice().sort((m, n) => (m.x - n.x) || (m.y - n.y));
    if (p.length < 3) return p;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [];
    for (const q of p) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
      lower.push(q);
    }
    const upper = [];
    for (let i = p.length - 1; i >= 0; i--) {
      const q = p[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
      upper.push(q);
    }
    upper.pop();
    lower.pop();
    return lower.concat(upper);
  }

  /** 带状轮廓：沿笔迹中心线按「法线方向」外扩半个笔宽再加余量
   *  （原稿按 y 方向偏移，在竖直段会退化成零宽） */
  _bandPath(path, strokes) {
    for (const s of strokes) {
      const pts = this._polyline(s);
      if (pts.length < 2) continue;
      const left = [];
      const right = [];
      for (let i = 0; i < pts.length; i++) {
        const prev = pts[Math.max(i - 1, 0)];
        const next = pts[Math.min(i + 1, pts.length - 1)];
        let tx = next.x - prev.x;
        let ty = next.y - prev.y;
        const mag = Math.hypot(tx, ty) || 1;
        tx /= mag;
        ty /= mag;
        const nx = -ty, ny = tx; // 法线
        const w = Math.max(this._widthAt(s, i / (pts.length - 1)) / 2 + 4, 4);
        // 端头沿切线方向补一个半径，避免收尾出现缺口
        const cap = i === 0 ? -w : i === pts.length - 1 ? w : 0;
        left.push({ x: pts[i].x + nx * w + tx * cap, y: pts[i].y + ny * w + ty * cap });
        right.push({ x: pts[i].x - nx * w + tx * cap, y: pts[i].y - ny * w + ty * cap });
      }
      path.moveTo(left[0].x, left[0].y);
      for (let i = 1; i < left.length; i++) path.lineTo(left[i].x, left[i].y);
      for (let i = right.length - 1; i >= 0; i--) path.lineTo(right[i].x, right[i].y);
      path.closePath();
    }
    return path;
  }

  /** 凸包轮廓：块内全部采样点的凸包，沿质心方向外扩 pad，覆盖笔迹之间的空隙 */
  _hullPath(path, strokes, pad = 0) {
    const all = [];
    for (const s of strokes) for (const p of this._polyline(s)) all.push(p);
    const hull = this._convexHull(all);
    if (hull.length < 3) return this._bandPath(path, strokes); // 共线/单点退化
    const cx = hull.reduce((a, p) => a + p.x, 0) / hull.length;
    const cy = hull.reduce((a, p) => a + p.y, 0) / hull.length;
    const out = hull.map((p) => {
      const dx = p.x - cx, dy = p.y - cy;
      const m = Math.hypot(dx, dy) || 1;
      return { x: p.x + (dx / m) * pad, y: p.y + (dy / m) * pad };
    });
    path.moveTo(out[0].x, out[0].y);
    for (let i = 1; i < out.length; i++) path.lineTo(out[i].x, out[i].y);
    path.closePath();
    return path;
  }

  _buildBlockPath(block) {
    const mode = block.fillMode || 'band';
    const pad = block.fillPad != null ? block.fillPad : (mode === 'hull' ? 0 : 8);
    const ckey = `${block.id}#${mode}#${pad}`;
    if (this._fillCache.has(ckey)) return this._fillCache.get(ckey);
    const path = new Path2D();
    const strokes = block.strokeIds
      .map((id) => this.doc.strokes.find((s) => s.id === id))
      .filter(Boolean);

    if (mode === 'bbox') {
      const bb = block.bbox || this._strokesBBox(strokes);
      path.rect(bb.minX, bb.minY, bb.maxX - bb.minX, bb.maxY - bb.minY);
    } else if (mode === 'hull') {
      this._hullPath(path, strokes, pad);
    } else {
      this._bandPath(path, strokes);
    }

    this._fillCache.set(ckey, path);
    return path;
  }

  /** 块命中测试：包围盒粗筛 → 带轮廓精判 → 凸包补判
   *  （只用带轮廓会漏掉笔迹之间空隙里的点，交互式点选体验很差） */
  hitTest(x, y) {
    const inPath = (path) => {
      try {
        return this.ctx.isPointInPath(path, x, y);
      } catch {
        return true; // 环境不支持 Path2D 命中判定时退化为包围盒结果
      }
    };
    for (const b of this.doc.blocks) {
      if (!b.bbox) continue;
      if (x < b.bbox.minX || x > b.bbox.maxX || y < b.bbox.minY || y > b.bbox.maxY) continue;
      if (inPath(this._buildBlockPath(b))) return b.id;
      const strokes = b.strokeIds
        .map((id) => this.doc.strokes.find((s) => s.id === id))
        .filter(Boolean);
      if (inPath(this._hullPath(new Path2D(), strokes))) return b.id;
    }
    return null;
  }

  /* ---------- 精确形状 / 图层 / 剪切 ---------- */

  /**
   * 新增一个「精确闭合形状」——用于裙摆、发片、衣领等不规则区域的精确填色，
   * 而不是 fillBlock 的 hull/band/bbox 粗略扩张。
   *
   * def 字段：
   *   id        唯一标识
   *   points    {x,y}[] 顶点序列（闭合轮廓）；与 d 二选一
   *   d         SVG 路径字符串（M/L/Q/C/Z）。给出时直接交给 Path2D，不再走顶点拟合。
   *             用于图片矢量化复刻：imagetracer 输出的是带二次贝塞尔的精确路径，
   *             拆成顶点再做曲线拟合会引入 1px 缝隙，整图碎成白点。原样使用可无损还原。
   *   close     true（默认）自动闭合
   *   smooth    false | 'catmull' | 'quad'：顶点间曲线拟合（默认 'catmull'，更贴合手绘轮廓）
   *   tension   catmull 张力（0~1，越小越圆滑），默认 1
   *   holes     {x,y}[][] 可选内孔（evenodd 挖空）
   *   fill      颜色描述（字符串或渐变对象，见 parseColor）
   *   fillAlpha 填充透明度，默认 1
   *   stroke    描边颜色描述（可选）
   *   strokeWidth 描边宽度
   *   z         图层顺序（越大越靠上，默认按添加顺序）
   *   clipTo    shape id 或 {points,...}：把本形状绘制限制在该路径内（clip）
   *   layer     'ink'（默认，可被橡皮擦）| 'top'（最上层，不受橡皮影响）
   */
  addShape(def = {}) {
    this._pushHistory();
    const { at, ...rest } = def;
    const shape = this._normalizeShape(rest);
    this.doc.shapes = this.doc.shapes || [];
    if (at != null && Number.isInteger(at) && at >= 0) {
      // 在目标图层渲染序的指定位置插入，层内 z 重编号（0 在最下）
      const layer = shape.layer || 'ink';
      const list = this.doc.shapes
        .filter((s) => (s.layer || 'ink') === layer)
        .slice()
        .sort((a, b) => (a.z || 0) - (b.z || 0));
      list.splice(Math.min(at, list.length), 0, shape);
      list.forEach((s, i) => { s.z = i; });
      const others = this.doc.shapes.filter((s) => (s.layer || 'ink') !== layer);
      this.doc.shapes = others.concat(list);
      return shape;
    }
    this.doc.shapes.push(shape);
    return shape;
  }

  /** 归一化形状定义：补齐默认字段（addShape / addSVG / editShapes 共用） */
  _normalizeShape(def = {}) {
    const id = def.id || `sh${(this.doc.shapes || []).length + 1}`;
    return {
      id,
      points: (def.points || []).map((p) => ({ x: p.x, y: p.y })),
      d: def.d || null,
      close: def.close !== false,
      smooth: def.smooth !== undefined ? def.smooth : 'catmull',
      tension: def.tension != null ? def.tension : 1,
      holes: def.holes || [],
      fill: def.fill != null ? def.fill : null,
      fillAlpha: def.fillAlpha != null ? def.fillAlpha : 1,
      fillRule: def.fillRule === 'nonzero' ? 'nonzero' : 'evenodd',
      stroke: def.stroke != null ? def.stroke : null,
      strokeWidth: def.strokeWidth != null ? def.strokeWidth : 2,
      strokeAlpha: def.strokeAlpha != null ? def.strokeAlpha : 1,
      dash: def.dash || null,
      z: def.z != null ? def.z : (this.doc.shapes || []).length,
      clipTo: def.clipTo || null,
      layer: def.layer || 'ink',
      alpha: def.alpha != null ? def.alpha : 1,
      blur: def.blur != null ? def.blur : 0,
    };
  }

  removeShape(id) {
    this._pushHistory();
    const n = (this.doc.shapes || []).length;
    this.doc.shapes = (this.doc.shapes || []).filter((s) => s.id !== id);
    return n - this.doc.shapes.length;
  }

  /**
   * 导入 SVG（文件路径或 SVG 字符串）为可编辑形状。
   *   fit:'resize'（默认）画布改成 SVG 尺寸（或 opts.width/height 指定的目标尺寸）；
   *   fit:'none' 保持画布尺寸，按 scale/offset 把 SVG 坐标映射到画布。
   *   其它：layer:'ink'|'top'、replace（清空已有 shapes）、precision（路径小数位）、idPrefix。
   * 整批导入只压一次历史，可一次 undo 撤销。
   * @returns {{shapes:number, width:number, height:number, viewBox:object, warnings:string[], ids:string[]}}
   */
  addSVG(source, opts = {}) {
    let svgText;
    if (typeof source === 'string' && source.trim().startsWith('<')) {
      svgText = source;
    } else if (typeof source === 'string') {
      const p = pathModule.resolve(source);
      if (!fs.existsSync(p)) {
        const e = new Error(`SVG 文件不存在: ${source}`);
        e.code = 'SVG_NOT_FOUND';
        throw e;
      }
      svgText = fs.readFileSync(p, 'utf8');
    } else {
      throw new Error('addSVG: 需要 SVG 字符串或文件路径');
    }
    const fit = opts.fit === 'none' ? 'none' : 'resize';
    const parsed = parseSVG(svgText, {
      fit,
      // fit=resize 时才把目标尺寸传给解析器；fit=none 只按 scale/offset 映射
      width: fit === 'resize' ? opts.width : undefined,
      height: fit === 'resize' ? opts.height : undefined,
      scale: opts.scale,
      offset: opts.offset,
      precision: opts.precision != null ? opts.precision : 2,
    });
    if (fit === 'resize' && (this.width !== parsed.width || this.height !== parsed.height)) {
      this.resize({ width: parsed.width, height: parsed.height, unit: 'px' });
    }
    const layer = opts.layer === 'top' ? 'top' : 'ink';
    // 先压一次历史（改动前快照），整批导入可一次 undo 撤销；
    // 直接 push 进 doc.shapes，不走 addShape 以免逐形状压栈
    if (opts.replace === true || parsed.shapes.length > 0) this._pushHistory();
    if (opts.replace === true) this.doc.shapes = [];
    const prefix = opts.idPrefix || 'svg';
    const existing = new Set((this.doc.shapes || []).map((s) => s.id));
    // 新形状接在目标图层已有形状之上（各层独立堆叠）
    const layerMaxZ = (this.doc.shapes || [])
      .filter((s) => (s.layer || 'ink') === layer)
      .reduce((m, s) => Math.max(m, s.z || 0), -1);
    const added = [];
    let n = 1;
    for (const def of parsed.shapes) {
      let id;
      do { id = `${prefix}:${n++}`; } while (existing.has(id));
      existing.add(id);
      const shape = this._normalizeShape({ ...def, id, layer });
      shape.z = layerMaxZ + 1 + added.length;
      this.doc.shapes.push(shape);
      added.push(shape);
    }
    return {
      shapes: added.length,
      width: this.width,
      height: this.height,
      viewBox: parsed.viewBox,
      warnings: parsed.warnings,
      ids: added.map((s) => s.id),
    };
  }

  /**
   * 按索引编辑形状（pen_edit 风格）：插入 / 删除 / 替换 / 调整叠放顺序。
   * 索引是目标图层内按 z 的绘制顺序（0 在最下，listShapes 的 index 即此值）。
   * 每条编辑为 {index, remove?, operations?} 或 {from, to}；先整体校验再应用到副本，
   * 任一失败整批不生效（不改文档也不压历史）。成功后层内 z 重编号为 0..n-1。
   * @returns {{count:number, edits:string[]}}
   */
  editShapes(edits, opts = {}) {
    const layer = opts.layer === 'top' ? 'top' : 'ink';
    if (!Array.isArray(edits) || edits.length === 0) throw new Error('editShapes: edits 必须是非空数组');
    if (edits.length > 200) throw new Error('editShapes: 一次最多 200 条编辑');
    const layerShapes = (this.doc.shapes || [])
      .filter((s) => (s.layer || 'ink') === layer)
      .slice()
      .sort((a, b) => (a.z || 0) - (b.z || 0));
    let list = layerShapes.slice();
    const summaries = [];
    // 插入形状若未给 id，自动取一个未占用的 shN，避免与已有 id 冲突
    const usedIds = new Set((this.doc.shapes || []).map((s) => s.id));
    let nextId = usedIds.size + 1;
    const freshId = () => {
      let id;
      do { id = `sh${nextId++}`; } while (usedIds.has(id));
      usedIds.add(id);
      return id;
    };
    const normalize = (def) => this._normalizeShape({ ...def, id: def.id || freshId(), layer });
    for (let i = 0; i < edits.length; i++) {
      const path = `edits[${i}]`;
      const edit = prepareShapeEdit(edits[i], i, normalize);
      if (edit.kind === 'move') {
        list = moveShapeInList(list, edit.from, edit.to, path);
        summaries.push(`moved ${edit.from} -> ${edit.to}`);
        continue;
      }
      list = spliceShapeList(list, edit.index, edit.remove, edit.inserted, path);
      const parts = [];
      if (edit.remove > 0) parts.push(`removed ${edit.remove} at ${edit.index}`);
      if (edit.inserted.length > 0) parts.push(`inserted ${edit.inserted.length} at ${edit.index}`);
      summaries.push(parts.join(', '));
    }
    // 全部成功后才写回：层内 z 重编号，其它图层保持不动
    list.forEach((s, i) => { s.z = i; });
    const others = (this.doc.shapes || []).filter((s) => (s.layer || 'ink') !== layer);
    this._pushHistory();
    this.doc.shapes = others.concat(list);
    return { count: list.length, edits: summaries };
  }

  /** 由顶点构造精确 Path2D（含曲线拟合与内孔） */
  _shapePath(shape, points = shape.points) {
    const path = new Path2D();
    // 原始 SVG 路径优先：精确还原，不做任何离散化或拟合
    if (shape.d) {
      const p2 = new Path2D(shape.d);
      return p2;
    }
    const pts = points;
    if (!pts || pts.length < 2) return path;
    path.moveTo(pts[0].x, pts[0].y);
    const close = shape.close !== false;
    const smooth = shape.smooth;
    if (smooth === 'catmull' && pts.length >= 3) {
      // 闭合 Catmull-Rom：把每段拟合成三次贝塞尔，端点用环绕索引
      const N = pts.length;
      const at = (i) => pts[((i % N) + N) % N];
      const segs = close ? N : N - 1;
      const tension = shape.tension != null ? shape.tension : 1;
      for (let i = 0; i < segs; i++) {
        const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
        // centripetal 近似的贝塞尔控制点（张力缩放切线）
        const c1x = p1.x + ((p2.x - p0.x) / 6) * tension;
        const c1y = p1.y + ((p2.y - p0.y) / 6) * tension;
        const c2x = p2.x - ((p3.x - p1.x) / 6) * tension;
        const c2y = p2.y - ((p3.y - p1.y) / 6) * tension;
        path.bezierCurveTo(c1x, c1y, c2x, c2y, p2.x, p2.y);
      }
      if (close) path.closePath();
    } else if (smooth === 'quad' && pts.length >= 3) {
      // 二次贝塞尔中点法：平滑且过点之间
      const N = pts.length;
      let start = pts[0];
      for (let i = 1; i < (close ? N + 1 : N); i++) {
        const cur = pts[i % N], next = pts[(i + 1) % N];
        const mx = (start.x + cur.x) / 2, my = (start.y + cur.y) / 2;
        path.quadraticCurveTo(start.x, start.y, mx, my);
        start = cur;
      }
      if (close) path.closePath(); else path.lineTo(pts[N - 1].x, pts[N - 1].y);
    } else {
      for (let i = 1; i < pts.length; i++) path.lineTo(pts[i].x, pts[i].y);
      if (close) path.closePath();
    }
    // 内孔（evenodd 由 fill 时指定）
    for (const hole of shape.holes || []) {
      if (!hole || hole.length < 2) continue;
      path.moveTo(hole[0].x, hole[0].y);
      for (let i = 1; i < hole.length; i++) path.lineTo(hole[i].x, hole[i].y);
      path.closePath();
    }
    return path;
  }

  /** 求形状包围盒（含内孔不影响，取外轮廓即可） */
  _shapeBBox(shape) {
    const pts = shape.points || [];
    if (!pts.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
    return { minX, minY, maxX, maxY };
  }

  /** 解析 clipTo：返回要 clip 的 Path2D（支持 shape id / 内联定义 / SVG 导入的 {d}） */
  _clipPath(clipTo) {
    if (!clipTo) return null;
    if (typeof clipTo === 'string') {
      const s = (this.doc.shapes || []).find((x) => x.id === clipTo);
      return s ? this._shapePath(s) : null;
    }
    if (clipTo.d) return new Path2D(clipTo.d);
    if (clipTo.points) {
      return this._shapePath({ close: true, smooth: clipTo.smooth || 'catmull', holes: [] }, clipTo.points);
    }
    return null;
  }

  /** 渲染形状图层：按 z 排序，应用 clipTo 与渐变填充 */
  _renderShapes(ctx, layer) {
    const shapes = (this.doc.shapes || [])
      .filter((s) => (s.layer || 'ink') === layer)
      .slice()
      .sort((a, b) => (a.z || 0) - (b.z || 0));
    for (const s of shapes) {
      const path = this._shapePath(s);
      const bb = this._shapeBBox(s);
      ctx.save();
      // 形状柔化：水墨云雾、虚化远景靠它。blur 用 ctx.filter 实现，
      // 对填充和描边同时生效，绘制完由 ctx.restore() 复位。
      if (s.blur > 0) ctx.filter = `blur(${s.blur}px)`;
      ctx.globalAlpha = s.alpha != null ? s.alpha : 1;
      const cp = this._clipPath(s.clipTo);
      if (cp) ctx.clip(cp, 'evenodd');
      const rule = s.fillRule === 'nonzero' ? 'nonzero' : 'evenodd';
      if (s.fill != null) {
        ctx.globalAlpha = (s.alpha != null ? s.alpha : 1) * (s.fillAlpha != null ? s.fillAlpha : 1);
        ctx.fillStyle = parseColor(ctx, s.fill, bb);
        ctx.fill(path, rule);
      }
      // strokeWidth 为 0 表示不描边：Canvas 会忽略非法/零线宽，必须显式跳过
      if (s.stroke != null && s.strokeWidth !== 0) {
        ctx.globalAlpha = (s.alpha != null ? s.alpha : 1) * (s.strokeAlpha != null ? s.strokeAlpha : 1);
        ctx.strokeStyle = parseColor(ctx, s.stroke, bb);
        ctx.lineWidth = s.strokeWidth != null ? s.strokeWidth : 2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        if (s.dash) ctx.setLineDash(s.dash);
        ctx.stroke(path);
        ctx.setLineDash([]);
      }
      ctx.restore();
    }
  }

  /** 形状清单（按图层 ink→top、层内渲染序 z 排序，附层内 index；供 AI 巡检与 editShapes 定位） */
  listShapes() {
    const layerOrder = { ink: 0, top: 1 };
    const shapes = (this.doc.shapes || []).slice().sort((a, b) => {
      const la = layerOrder[a.layer || 'ink'] ?? 2, lb = layerOrder[b.layer || 'ink'] ?? 2;
      if (la !== lb) return la - lb;
      return (a.z || 0) - (b.z || 0);
    });
    const counters = {};
    return shapes.map((s) => {
      const layer = s.layer || 'ink';
      const index = counters[layer] ?? 0;
      counters[layer] = index + 1;
      return {
        index, id: s.id, z: s.z, layer,
        fill: !!s.fill, stroke: !!s.stroke,
        fillColor: typeof s.fill === 'string' ? s.fill : (s.fill ? 'gradient' : null),
        strokeColor: typeof s.stroke === 'string' ? s.stroke : (s.stroke ? 'gradient' : null),
        clipTo: s.clipTo,
      };
    });
  }

  /* ---------- 渲染管线 ---------- */

  /**
   * 四段式管线（墨层离屏合成，保证橡皮擦除后露出纸白而非透明）：
   *   墨层：1 笔迹(source-over) → 2 块底色(destination-over，压在线稿下方) → 3 橡皮(destination-out)
   *   纸面：4 白底 → 5 纸纹 → 6 叠加墨层
   */
  render() {
    const ic = this.inkCtx;
    ic.clearRect(0, 0, this.width, this.height);

    // 0. 墨层内的图片（可被橡皮擦，块底色会垫在它下面）
    this._drawImages(ic, 'ink');

    // 1. 笔迹
    for (const s of this.doc.strokes) this._renderStroke(s);

    // 2. 块底色 —— destination-over 压在已有笔迹下方，线稿不被糊住
    ic.save();
    ic.globalCompositeOperation = 'destination-over';
    for (const block of this.doc.blocks) {
      if (!block.fill) continue;
      ic.globalAlpha = block.fillAlpha ?? 0.35;
      ic.fillStyle = block.fill;
      ic.fill(this._buildBlockPath(block));
    }
    ic.restore();

    // 2.5 精确形状（layer:'ink'）——按 z 排序，支持渐变填充与 clipTo
    this._renderShapes(ic, 'ink');

    // 3. 橡皮
    for (const e of this.doc.erasers) this._renderEraser(e);

    // 4. 纸面（必须显式填白，新建画布默认全透明）
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = this.doc.meta?.background || '#ffffff';
    ctx.fillRect(0, 0, this.width, this.height);

    // 5. 纸纹（底色全透明时跳过：纸纹是给纸面用的，透明底上叠加会露出噪点）
    if (this.doc.paper && (this.doc.meta?.backgroundAlpha ?? 1) > 0) this._renderPaper(ctx);

    // 5.5 图片（默认层：纸上、墨下，像贴上去的参考图）
    this._drawImages(ctx, 'paper');

    // 6. 叠加墨层（显式目标尺寸，兼容 SSAA 缩放上下文：ink 物理尺寸可能是 w*F，
    //   在 scale(F) 的上下文里必须按逻辑尺寸 w×h 绘制，否则会被放大 F² 倍错位）。
    //   分片渲染时墨层只覆盖逻辑 y∈[y0Log, y0Log+hLog)，按该区域贴回。
    const band = this._band;
    if (band) ctx.drawImage(this.ink, 0, band.y0Log, this.width, band.hLog);
    else ctx.drawImage(this.ink, 0, 0, this.width, this.height);

    // 6.5 图片（顶层：盖在线稿之上）
    this._drawImages(ctx, 'top');

    // 7. 精确形状（layer:'top'）——盖在线稿/线框之上，不受橡皮影响
    this._renderShapes(ctx, 'top');

    // 8. 透明线框图层（最上层，不受橡皮影响）
    this._renderOverlays(ctx);
    return this;
  }

  /* ---- 弧长参数化：建立累积弧长表，用于等距打点与匀速分段 ---- */
  _arcTable(stroke) {
    const key = `${stroke.id}#arc`;
    if (this._sampleCache.has(key)) return this._sampleCache.get(key);
    const dense = Math.max(this._segmentsFor(stroke) * 4, 240);
    const ts = [], xs = [], ys = [], cum = [0];
    for (let i = 0; i <= dense; i++) {
      const t = i / dense;
      const p = this._sample(stroke.points, stroke.shape, t);
      ts.push(t); xs.push(p.x); ys.push(p.y);
      if (i > 0) cum.push(cum[i - 1] + Math.hypot(p.x - xs[i - 1], p.y - ys[i - 1]));
    }
    const tbl = { ts, xs, ys, cum, total: cum[cum.length - 1] || 1 };
    this._sampleCache.set(key, tbl);
    return tbl;
  }

  /** u∈[0,1] 为弧长比例，返回对应贝塞尔参数 t */
  _tAtArc(tbl, u) {
    const target = u * tbl.total;
    let lo = 0, hi = tbl.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tbl.cum[mid] < target) lo = mid + 1; else hi = mid;
    }
    const i = Math.max(1, lo);
    const c0 = tbl.cum[i - 1], c1 = tbl.cum[i];
    const f = c1 > c0 ? (target - c0) / (c1 - c0) : 0;
    return tbl.ts[i - 1] + (tbl.ts[i] - tbl.ts[i - 1]) * f;
  }

  _centerline(stroke, n) {
    const tbl = this._arcTable(stroke);
    const out = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const t = this._tAtArc(tbl, u);
      const p = this._sample(stroke.points, stroke.shape, t);
      const q = this._sample(stroke.points, stroke.shape, Math.min(1, t + 1e-4));
      let tx = q.x - p.x, ty = q.y - p.y;
      const m = Math.hypot(tx, ty) || 1;
      out.push({ x: p.x, y: p.y, tx: tx / m, ty: ty / m, t, u });
    }
    return out;
  }

  _renderStroke(s) {
    const mode = s.mode || this.defaultStrokeMode;
    const fix = s.fixBamboo !== undefined ? s.fixBamboo : this.fixBamboo;
    // 墨韵柔化：ctx.filter 对后续所有绘制生效，各模式（pi/ribbon/segment…）都受益，
    // 用来做水墨湿边、远山虚化、光晕。绘制完必须复位，否则会污染后续笔迹。
    if (s.blur > 0) {
      const ctx = this.inkCtx;
      ctx.save();
      ctx.filter = `blur(${s.blur}px)`;
      try {
        this._renderStrokeMode(s, mode, fix);
      } finally {
        ctx.restore();
        ctx.filter = 'none';
      }
      return;
    }
    this._renderStrokeMode(s, mode, fix);
  }

  /** 按 mode 分派到具体渲染器（blur 包装层的内部实现） */
  _renderStrokeMode(s, mode, fix) {
    if (fix && (mode === 'segment' || mode === 'spline')) {
      return this._renderSegmentFixed(s, mode === 'spline');
    }
    switch (mode) {
      case 'pi': return this._renderPi(s);
      case 'stamp': return this._renderStamp(s);
      case 'ribbon': return this._renderRibbon(s);
      case 'chain': return this._renderChain(s);
      case 'sketchy': return this._renderSketchy(s);
      case 'spline': return this._renderSegment(s, true);
      default: return this._renderSegment(s, false);
    }
  }

  /** 构造按 t 或弧长等分的中心线点列（含切线） */
  _strokeLine(s, byArc = false, segsOverride) {
    const segs = segsOverride || this._segmentsFor(s);
    const at = byArc ? (u) => this._tAtArc(this._arcTable(s), u) : (u) => u;
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const t = at(i / segs);
      const p = this._sample(s.points, s.shape, t);
      pts.push({ x: p.x, y: p.y, t });
    }
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(i - 1, 0)], b = pts[Math.min(i + 1, pts.length - 1)];
      let tx = b.x - a.x, ty = b.y - a.y;
      const m = Math.hypot(tx, ty) || 1;
      pts[i].tx = tx / m;
      pts[i].ty = ty / m;
    }
    return pts;
  }

  /** 由中心线点列 [from..to] 构造变宽闭合带状多边形；只在整条两端加圆帽方向延伸 */
  _ribbonPathFrom(line, s, from, to, wholeFrom = 0, wholeTo = line.length - 1) {
    const p = new Path2D();
    const left = [], right = [];
    for (let i = from; i <= to; i++) {
      const q = line[i];
      const w = Math.max(this._widthAt(s, q.t) / 2, 0.05);
      const nx = -q.ty, ny = q.tx;
      const cap = i === wholeFrom ? -w : i === wholeTo ? w : 0;
      left.push({ x: q.x + nx * w + q.tx * cap, y: q.y + ny * w + q.ty * cap });
      right.push({ x: q.x - nx * w + q.tx * cap, y: q.y - ny * w + q.ty * cap });
    }
    p.moveTo(left[0].x, left[0].y);
    for (let i = 1; i < left.length; i++) p.lineTo(left[i].x, left[i].y);
    for (let i = right.length - 1; i >= 0; i--) p.lineTo(right[i].x, right[i].y);
    p.closePath();
    return p;
  }

  /** 竹节修复：段间不再「各自 stroke 再靠 round 帽互相压盖」，整条合成一个 Path2D 一次 fill。
   *  重叠区只被填充一次，alpha 不叠加，所以接点不会变深；
   *  alpha 有渐变时按纵向切片，相邻片共享边界点（不重叠），也不会再叠出横纹。 */
  _renderSegmentFixed(s, byArc = false) {
    const ctx = this.inkCtx;
    // 最小段长保障：段长过大时折线近似压不住曲率，中心线会跑出轮廓外（断线）。
    // 每段不超过 10px，段数取 max(用户 segments, 弧长/10)。
    const totalArc = this._arcTable(s).total;
    const need = Math.max(this._segmentsFor(s), Math.ceil(totalArc / 10));
    const line = this._strokeLine(s, byArc, need);
    const n = line.length - 1;
    if (n < 1) return;
    const a0 = (s.alpha || [1, 1])[0], a1 = (s.alpha || [1, 1])[1];
    if (Math.abs(a0 - a1) < 1e-6) {
      ctx.fillStyle = s.color || '#2b2b2b';
      ctx.globalAlpha = a0;
      ctx.fill(this._ribbonPathFrom(line, s, 0, n));
      ctx.globalAlpha = 1;
      return;
    }
    this._fillGradientRibbon(line, s, n);
  }

  /**
   * 按 alpha 渐变填充一条带状轮廓。
   * 关键点：
   *  1) slices 不能超过段数 —— 否则 round 后出现空片被跳过，直接断线；
   *  2) 相邻片共边时抗锯齿各覆盖一半，alpha 会合成出 1px 浅缝，
   *     所以整条笔触先在 2 倍局部离屏画布上画完，再缩回原尺寸把缝摊平。
   */
  _fillGradientRibbon(line, s, n) {
    const ctx = this.inkCtx;
    const rgb = parseHexRgb(s.color || '#2b2b2b');
    const aOf = (i) => this._alphaAt(s, line[i].t != null ? line[i].t : i / n);

    // ① 首选：整条一次 fill + 起终点线性渐变。
    //    不分片 → 没有共边抗锯齿、没有接缝；只要曲线在起终点方向上的投影单调
    //    且与参数 t 足够接近（常规 S 形 / C 形 / 直线误差都在 1~10 灰度内），渐变就是对的。
    const p0 = line[0], pn = line[n];
    const dx = pn.x - p0.x, dy = pn.y - p0.y;
    const L2 = dx * dx + dy * dy;
    if (rgb && L2 > 1e-6) {
      let linearOk = true, prevProj = -Infinity;
      const step = Math.max(1, Math.floor(n / 40));
      for (let i = 0; i <= n; i += step) {
        const q = line[i];
        const proj = ((q.x - p0.x) * dx + (q.y - p0.y) * dy) / L2;
        if (proj < prevProj - 1e-6) { linearOk = false; break; }
        prevProj = proj;
        const tRef = line[i].t != null ? line[i].t : i / n;
        if (Math.abs(proj - tRef) > 0.06) { linearOk = false; break; }
      }
      if (linearOk) {
        const g = ctx.createLinearGradient(p0.x, p0.y, pn.x, pn.y);
        g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${aOf(0)})`);
        g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${aOf(n)})`);
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.fillStyle = g;
        ctx.fill(this._ribbonPathFrom(line, s, 0, n));
        ctx.restore();
        ctx.globalAlpha = 1;
        return;
      }
    }

    // ② 兜底（回环等投影不单调的曲线）：分片 + 局部超采样，把共边抗锯齿的浅缝摊平。
    const slices = Math.max(1, Math.min(s.slices || 12, n)); // 不能超过段数，否则空片会被跳过导致断线
    const wMax = Math.max((s.width || [4, 4])[0], (s.width || [4, 4])[1]);
    const pad = wMax / 2 + 4;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const q of line) {
      minX = Math.min(minX, q.x); minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y);
    }
    const bx = Math.floor(minX - pad), by = Math.floor(minY - pad);
    const bw = Math.ceil(maxX + pad) - bx, bh = Math.ceil(maxY + pad) - by;
    if (bw <= 0 || bh <= 0) return;

    const SS = s.supersample != null ? s.supersample : 2;
    let target = ctx, tmp = null;
    if (SS > 1) {
      tmp = createCanvas(bw * SS, bh * SS);
      target = tmp.getContext('2d');
      target.lineCap = 'round';
      target.lineJoin = 'round';
      target.scale(SS, SS);
      target.translate(-bx, -by);
    }

    for (let k = 0; k < slices; k++) {
      const from = Math.round((k * n) / slices);
      const to = Math.round(((k + 1) * n) / slices);
      if (to <= from) continue;
      const path = this._ribbonPathFrom(line, s, from, to);
      const aFrom = aOf(from), aTo = aOf(to);
      if (rgb) {
        const g = target.createLinearGradient(line[from].x, line[from].y, line[to].x, line[to].y);
        g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${aFrom})`);
        g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${aTo})`);
        target.globalAlpha = 1;
        target.fillStyle = g;
        target.fill(path);
      } else {
        target.globalAlpha = (aFrom + aTo) / 2;
        target.fillStyle = s.color || '#2b2b2b';
        target.fill(path);
      }
    }

    ctx.save();
    ctx.globalAlpha = 1;
    if (tmp) ctx.drawImage(tmp, bx, by, bw, bh);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /** 模式 segment：逐段 stroke，但「原生地」不产生竹节。
   *
   *  竹节根因：round 帽让相邻段在接点重叠，半透明像素被二次叠加 → 该点变深。
   *  原生解法（不依赖 fixBamboo 的 ribbon 合并）：
   *   1) 在本地离屏画布上，用 round 帽逐段画「完全不透明」的变宽笔迹；
   *      重叠区是纯色叠纯色，不会变深（alpha 恒为 1 时叠加幂等）；
   *   2) 再用一次线性渐变遮罩（destination-in）把整条的 alpha 渐变整体贴上；
   *      遮罩只作用一次，不存在逐段叠加 → 接点平滑、无鼓点、无横纹。
   *  这仍是 Canvas 原生 stroke 路径，只是把「渐变」从每段属性提升为整条遮罩。
   *  byArc=true（spline）时按弧长等分，急弯处段长同样均匀。
   */
  _renderSegment(s, byArc = false) {
    const ctx = this.inkCtx;
    const tbl = this._arcTable(s);
    const maxStep = s.maxStep || 2;
    const segs = Math.max(this._segmentsFor(s), Math.ceil(tbl.total / maxStep));
    const at = byArc ? (u) => this._tAtArc(tbl, u) : (u) => u;

    // 采样中心线（含端点）
    const pts = new Array(segs + 1);
    for (let i = 0; i <= segs; i++) {
      const t = at(i / segs);
      const q = this._sample(s.points, s.shape, t);
      pts[i] = { x: q.x, y: q.y, t };
    }
    const p0 = pts[0], pn = pts[segs];
    const a0 = this._alphaAt(s, 0), a1 = this._alphaAt(s, 1);
    const color = s.color || '#2b2b2b';

    // alpha 恒定：直接画到墨层（不透明段叠不透明段，幂等无叠加）
    if (Math.abs(a0 - a1) < 1e-6 && a0 >= 0.999) {
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      for (let i = 0; i < segs; i++) {
        const pa = pts[i], pb = pts[i + 1], tm = (pa.t + pb.t) / 2;
        ctx.beginPath();
        ctx.moveTo(pa.x, pa.y);
        ctx.lineTo(pb.x, pb.y);
        ctx.lineWidth = this._widthAt(s, tm);
        ctx.globalAlpha = 1;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      return;
    }

    // 有透明度/渐变：离屏画不透明笔迹，再用渐变遮罩整体施加 alpha
    const wMax = Math.max(this._widthAt(s, 0), this._widthAt(s, 1)) + 4;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const q of pts) {
      minX = Math.min(minX, q.x); minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x); maxY = Math.max(maxY, q.y);
    }
    const bx = Math.floor(minX - wMax), by = Math.floor(minY - wMax);
    const bw = Math.ceil(maxX + wMax) - bx, bh = Math.ceil(maxY + wMax) - by;
    if (bw <= 0 || bh <= 0) return;
    const off = createCanvas(bw, bh);
    const oc = off.getContext('2d');
    oc.translate(-bx, -by);
    oc.strokeStyle = color;
    oc.lineCap = 'round';
    oc.lineJoin = 'round';
    oc.globalAlpha = 1;
    for (let i = 0; i < segs; i++) {
      const pa = pts[i], pb = pts[i + 1], tm = (pa.t + pb.t) / 2;
      oc.beginPath();
      oc.moveTo(pa.x, pa.y);
      oc.lineTo(pb.x, pb.y);
      oc.lineWidth = this._widthAt(s, tm);
      oc.stroke();
    }
    // 整条一次渐变遮罩
    oc.setTransform(1, 0, 0, 1, 0, 0);
    oc.globalCompositeOperation = 'destination-in';
    const rgb = parseHexRgb(color);
    if (rgb && Math.abs(a0 - a1) > 1e-6) {
      const g = oc.createLinearGradient(p0.x - bx, p0.y - by, pn.x - bx, pn.y - by);
      g.addColorStop(0, `rgba(0,0,0,${a0})`);
      g.addColorStop(1, `rgba(0,0,0,${a1})`);
      oc.fillStyle = g;
    } else {
      oc.fillStyle = `rgba(0,0,0,${a0})`;
    }
    oc.fillRect(0, 0, bw, bh);
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(off, bx, by);
    ctx.restore();
  }

  /** 模式 pi（pen ink / 打点）：沿弧长等距画实心圆点，同一 Path2D 一次 fill。
   *  非零环绕让重叠圆不叠加 alpha，因此没有接缝也没有鼓点。
   *  spacing 默认 = 最小半径 × 0.5；spacing 传 0 表示"每个采样点一个圆"。 */
  _renderPi(s) {
    const ctx = this.inkCtx;
    const tbl = this._arcTable(s);
    const rMin = Math.min(this._widthAt(s, 0), this._widthAt(s, 1)) / 2;
    const spacing = s.spacing != null ? s.spacing : Math.max(rMin * 0.5, 0.6);
    const n = spacing > 0 ? Math.max(Math.ceil(tbl.total / spacing), 2) : Math.max(this._segmentsFor(s) * 4, 240);
    const line = this._centerline(s, n);
    ctx.fillStyle = s.color || '#2b2b2b';
    ctx.globalAlpha = 1;
    const path = new Path2D();
    for (const q of line) {
      const r = Math.max(this._widthAt(s, q.t) / 2, 0.05);
      path.moveTo(q.x + r, q.y);
      path.arc(q.x, q.y, r, 0, Math.PI * 2);
    }
    // alpha 渐变：整条同色时用单次 alpha；有渐变时按纵向分片填充
    const a0 = (s.alpha || [1, 1])[0], a1 = (s.alpha || [1, 1])[1];
    if (Math.abs(a0 - a1) < 1e-6) {
      ctx.globalAlpha = a0;
      ctx.fill(path);
    } else {
      // 渐变：整条圆点集合一次 fill + 起终点线性渐变（与 ribbon 同理，避免分片叠加）
      const rgb = parseHexRgb(s.color || '#2b2b2b');
      const p0 = line[0], pn = line[line.length - 1];
      ctx.save();
      ctx.globalAlpha = 1;
      if (rgb) {
        const g = ctx.createLinearGradient(p0.x, p0.y, pn.x, pn.y);
        g.addColorStop(0, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${this._alphaAt(s, p0.t)})`);
        g.addColorStop(1, `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${this._alphaAt(s, pn.t)})`);
        ctx.fillStyle = g;
      } else {
        ctx.globalAlpha = (a0 + a1) / 2;
      }
      ctx.fill(path);
      ctx.restore();
    }
    ctx.globalAlpha = 1;
  }

  /** 模式 stamp：椭圆笔刷贴图，可指定长轴倍率与固定/跟随切线的角度（扁头笔、马克笔） */
  _renderStamp(s) {
    const ctx = this.inkCtx;
    const tbl = this._arcTable(s);
    const brush = s.brush || {};
    const elong = brush.elong || 1.6;
    const fixed = brush.angle != null ? (brush.angle * Math.PI) / 180 : null;
    const spacing = s.spacing != null ? s.spacing : Math.max(Math.min(this._widthAt(s, 0), this._widthAt(s, 1)) / 2 * 0.4, 0.6);
    const n = Math.max(Math.ceil(tbl.total / spacing), 2);
    const line = this._centerline(s, n);
    ctx.fillStyle = s.color || '#2b2b2b';
    const a0 = (s.alpha || [1, 1])[0], a1 = (s.alpha || [1, 1])[1];
    const single = Math.abs(a0 - a1) < 1e-6;
    const groups = single ? [line] : Array.from({ length: s.slices || 10 }, (_, k) => {
      const from = Math.floor((k / (s.slices || 10)) * line.length);
      const to = Math.min(line.length - 1, Math.ceil(((k + 1) / (s.slices || 10)) * line.length));
      return line.slice(from, to + 1);
    });
    groups.forEach((grp, gi) => {
      ctx.globalAlpha = single ? a0 : this._alphaAt(s, (gi + 0.5) / groups.length);
      const sp = new Path2D();
      for (const q of grp) {
        const r = Math.max(this._widthAt(s, q.t) / 2, 0.5);
        const ang = fixed != null ? fixed : Math.atan2(q.ty, q.tx);
        // 椭圆用 transform 拼进 Path2D 不方便，改为逐点 save/restore 直接 fill
        ctx.save();
        ctx.translate(q.x, q.y);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.ellipse(0, 0, r * elong, r, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      void sp;
    });
    ctx.globalAlpha = 1;
  }

  /** 模式 ribbon：变宽闭合带状多边形，一次 fill。彻底没有段间接缝。 */
  _renderRibbon(s) {
    const ctx = this.inkCtx;
    const totalArc = this._arcTable(s).total;
    const n = Math.max(this._segmentsFor(s) * 2, 96, Math.ceil(totalArc / 10));
    const line = this._centerline(s, n);
    const a0 = (s.alpha || [1, 1])[0], a1 = (s.alpha || [1, 1])[1];
    if (Math.abs(a0 - a1) < 1e-6) {
      ctx.fillStyle = s.color || '#2b2b2b';
      ctx.globalAlpha = a0;
      ctx.fill(this._ribbonPathFrom(line, s, 0, n));
      ctx.globalAlpha = 1;
      return;
    }
    this._fillGradientRibbon(line, s, n);
  }

  /** 模式 chain：变宽主体 + 两端半圆帽，合成「一条」连续闭合轮廓后一次 fill。
   *  注意：不能把圆和梯形作为多个子路径塞进同一条 Path2D —— 绕向相反时
   *  非零环绕规则会让重叠区相互抵消，笔触直接被填空。 */
  _renderChain(s) {
    const ctx = this.inkCtx;
    const n = Math.max(this._segmentsFor(s), 32);
    const line = this._centerline(s, n);
    ctx.fillStyle = s.color || '#2b2b2b';
    const rad = (q) => Math.max(this._widthAt(s, q.t) / 2, 0.05);
    const theta = (q) => Math.atan2(q.ty, q.tx);
    const build = (from, to) => {
      const p = new Path2D();
      const a = line[from], b = line[to];
      const ra = rad(a), rb = rad(b);
      const thA = theta(a), thB = theta(b);
      p.moveTo(a.x - Math.sin(thA) * ra * 0 + Math.cos(thA + Math.PI / 2) * ra, a.y + Math.sin(thA + Math.PI / 2) * ra);
      for (let i = from; i <= to; i++) {
        const q = line[i], r = rad(q), th = theta(q);
        p.lineTo(q.x + Math.cos(th + Math.PI / 2) * r, q.y + Math.sin(th + Math.PI / 2) * r);
      }
      // 末端半圆帽：从法线正向绕到负向，经过切线前进方向外侧
      p.arc(b.x, b.y, rb, thB + Math.PI / 2, thB - Math.PI / 2, true);
      for (let i = to; i >= from; i--) {
        const q = line[i], r = rad(q), th = theta(q);
        p.lineTo(q.x + Math.cos(th - Math.PI / 2) * r, q.y + Math.sin(th - Math.PI / 2) * r);
      }
      // 起端半圆帽：绕到笔触后方外侧
      p.arc(a.x, a.y, ra, thA - Math.PI / 2, thA + Math.PI / 2, true);
      p.closePath();
      return p;
    };
    const a0 = (s.alpha || [1, 1])[0], a1 = (s.alpha || [1, 1])[1];
    if (Math.abs(a0 - a1) < 1e-6) {
      ctx.globalAlpha = a0;
      ctx.fill(build(0, n));
      ctx.globalAlpha = 1;
    } else {
      this._fillGradientRibbon(line, s, n);
    }
  }

  /** 模式 sketchy：多遍抖动重绘，模拟手绘排线的"毛"感。pass 遍数，jitter 抖动像素 */
  _renderSketchy(s) {
    const passes = s.passes || 3;
    const jitter = s.jitter != null ? s.jitter : 2.2;
    let state = ((s.seed ?? 13) >>> 0) || 1;
    const rnd = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state / 4294967296 - 0.5; };
    const baseAlpha = (s.alpha || [1, 1]);
    const scale = 1 / Math.sqrt(passes); // 多遍叠加后视觉深度接近单遍
    for (let k = 0; k < passes; k++) {
      const dx = rnd() * jitter, dy = rnd() * jitter;
      const pts = s.points.map((p) => ({ x: p.x + dx + rnd() * jitter * 0.6, y: p.y + dy + rnd() * jitter * 0.6 }));
      const sub = {
        ...s, id: `${s.id}#sk${k}`, points: pts,
        alpha: [baseAlpha[0] * scale, baseAlpha[1] * scale], mode: 'spline',
      };
      this._renderSegment(sub, true);
      this._sampleCache.delete(sub.id);
    }
  }

  _renderEraser(e) {
    const ctx = this.inkCtx;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.globalAlpha = e.alpha ?? 1; // 0.3 左右即柔边橡皮
    ctx.fillStyle = 'rgba(0,0,0,1)';
    const { from, to } = e;
    const r = e.radius || 10;
    ctx.beginPath();
    ctx.arc(from.x, from.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(to.x, to.y, r, 0, Math.PI * 2);
    ctx.fill();
    // 两端点之间的等宽矩形，与两个圆取并集，保证轨迹连续
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const sin = Math.sin(angle) * r,
      cos = Math.cos(angle) * r;
    ctx.beginPath();
    ctx.moveTo(from.x + sin, from.y - cos);
    ctx.lineTo(to.x + sin, to.y - cos);
    ctx.lineTo(to.x - sin, to.y + cos);
    ctx.lineTo(from.x - sin, from.y + cos);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  /** 程序生成的纸纹噪声，叠在纸面上、墨层下（透明度建议 0.05~0.10） */
  _renderPaper(ctx) {
    const cfg = this.doc.paper;
    const key = `paper:${cfg.seed}|${this.width}x${this.height}`;
    let tex = SketchEngine._texCache.get(key);
    if (!tex) {
      const off = createCanvas(this.width, this.height);
      const octx = off.getContext('2d');
      const img = octx.createImageData(this.width, this.height);
      let state = (cfg.seed ?? 1) >>> 0 || 1;
      const rnd = () => {
        state ^= state << 13;
        state ^= state >>> 17;
        state ^= state << 5;
        state >>>= 0;
        return state / 4294967296;
      };
      const d = img.data;
      for (let i = 0; i < d.length; i += 4) {
        const v = 190 + Math.floor(rnd() * 65);
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v - Math.floor(rnd() * 8);
        d[i + 3] = 255;
      }
      octx.putImageData(img, 0, 0);
      tex = off;
      SketchEngine._texCache.set(key, off);
      if (SketchEngine._texCache.size > 3) {
        SketchEngine._texCache.delete(SketchEngine._texCache.keys().next().value);
      }
    }
    ctx.save();
    ctx.globalAlpha = cfg.alpha ?? 0.07;
    ctx.globalCompositeOperation = 'multiply';
    // 显式目标尺寸：兼容 SSAA/高分辨率缩放上下文与分块渲染（否则按纹素 1:1 贴会被放大 F 倍错位）
    ctx.drawImage(tex, 0, 0, this.width, this.height);
    ctx.restore();
  }


  /* ---------- 后期改线：按编号批量换色 / 隐藏 / 恢复 / 删除 ---------- */

  /** 列出可选编号，便于挑要处理的线 */
  listIds() {
    return {
      strokes: this.doc.strokes.map((x) => x.id),
      blocks: this.doc.blocks.map((b) => `${b.id}(${b.strokeIds.join(',')})`),
      overlays: (this.doc.overlays || []).map((o) => o.id),
    };
  }

  _resolveIds(target) {
    const ids = Array.isArray(target) ? target : [target];
    const out = new Set();
    for (const raw of ids) {
      // 支持直接给块编号：展开为块内全部笔迹
      const blk = this.doc.blocks.find((b) => b.id === raw);
      if (blk) { for (const sid of blk.strokeIds) out.add(sid); continue; }
      out.add(raw);
    }
    return [...out];
  }

  /** 把指定编号的线换成某种颜色（可传块编号，自动展开为块内的线） */
  recolorStrokes(target, color, opts = {}) {
    this._pushHistory();
    const ids = new Set(this._resolveIds(target));
    const changed = [];
    for (const st of this.doc.strokes) {
      if (!ids.has(st.id)) continue;
      if (st.origColor == null) st.origColor = st.color || '#2b2b2b';
      if (st.origAlpha == null) st.origAlpha = st.alpha || [1, 1];
      st.color = color;
      if (opts.alpha) st.alpha = Array.isArray(opts.alpha) ? opts.alpha : [opts.alpha, opts.alpha];
      changed.push(st.id);
    }
    this._fillCache.clear();
    return changed;
  }

  /** 隐藏线（换成纸白，线稿位置保留，可再恢复） */
  hideStrokes(target, paperColor = '#ffffff') {
    return this.recolorStrokes(target, paperColor);
  }

  /** 恢复被 recolor/hide 改过色的线 */
  restoreStrokes(target) {
    this._pushHistory();
    const ids = new Set(this._resolveIds(target));
    const changed = [];
    for (const st of this.doc.strokes) {
      if (!ids.has(st.id) || st.origColor == null) continue;
      st.color = st.origColor;
      if (st.origAlpha) st.alpha = st.origAlpha;
      delete st.origColor;
      delete st.origAlpha;
      changed.push(st.id);
    }
    this._fillCache.clear();
    return changed;
  }

  /** 彻底删除若干条线（块与填色随之失效，建议随后重跑 autoDetectBlocks） */
  removeStrokes(target) {
    this._pushHistory();
    const ids = new Set(this._resolveIds(target));
    const before = this.doc.strokes.length;
    this.doc.strokes = this.doc.strokes.filter((x) => !ids.has(x.id));
    this._fillCache.clear();
    this._sampleCache.clear();
    return before - this.doc.strokes.length;
  }

  /* ---------- 图片插入（仅 JPG / PNG） ---------- */

  static _IMAGE_EXT = /\.(jpe?g|png)$/i;

  /** 本地是否有可用的 ffmpeg（结果缓存，避免反复探测） */
  static ffmpegAvailable() {
    if (SketchEngine._ffmpegOk !== undefined) return SketchEngine._ffmpegOk;
    try {
      execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', timeout: 5000 });
      SketchEngine._ffmpegOk = true;
    } catch { SketchEngine._ffmpegOk = false; }
    return SketchEngine._ffmpegOk;
  }

  /**
   * 用本地 ffmpeg 把「未知格式」图片转成 PNG（取第 1 帧）。
   * 结果缓存在系统临时目录，按源文件内容哈希命名，同一文件只转一次。
   * @returns {string|null} 转换后的 PNG 路径；ffmpeg 不可用或转换失败时返回 null
   */
  static convertToPngWithFfmpeg(srcPath, buf) {
    if (!SketchEngine.ffmpegAvailable()) return null;
    const dir = pathModule.join(os.tmpdir(), 'a4-sketch-engine-cache');
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    const hash = crypto.createHash('md5').update(buf || fs.readFileSync(srcPath)).digest('hex').slice(0, 16);
    const out = pathModule.join(dir, `${hash}.png`);
    if (fs.existsSync(out)) return out;
    try {
      execFileSync('ffmpeg', [
        '-y', '-loglevel', 'error',
        '-i', srcPath,
        '-frames:v', '1',      // 动图只取第一帧
        '-pix_fmt', 'rgba',
        out,
      ], { stdio: 'ignore', timeout: 30000 });
      return fs.existsSync(out) ? out : null;
    } catch {
      return null;
    }
  }
  /** 文件头魔数：PNG 89 50 4E 47，JPEG FF D8 FF（另识别常见不支持格式用于报错） */
  static _magic(buf) {
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
    if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
    if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp';
    return null;
  }

  /**
   * 插入图片，仅支持 JPG / PNG。
   * 支持两种写法：
   *   engine.addImage({ path, center, leftTop, rightBottom, ... })
   *   engine.addImage(path, center, leftTop, rightBottom)
   *
   * @param {string} path        图片绝对路径（必填，.jpg/.jpeg/.png）
   * @param {{x:number,y:number}} [center]      图片中心坐标；
   *                                            只给 center 时按原图像素尺寸摆放
   * @param {{x:number,y:number}} [leftTop]     缩放后左上角
   * @param {{x:number,y:number}} [rightBottom] 缩放后右下角
   *        leftTop+rightBottom 决定缩放后的宽高；两者都给了 center 时，center 定位置、
   *        leftTop/rightBottom 只定大小；都不给 center 时取两者中点作中心。
   * @param {'paper'|'ink'|'top'} [layer='paper']  paper: 纸面上、线稿下（默认）；ink: 墨层内，可被橡皮擦；top: 最上层
   * @param {number} [alpha=1]   透明度
   * @param {number} [rotation=0] 旋转角（度，绕中心，顺时针）
   * @param {string} [id]        自定义编号
   * @returns {object} 已插入的图元记录
   */
  addImage(a, center, leftTop, rightBottom) {
    const o = typeof a === 'string'
      ? { path: a, center, leftTop, rightBottom }
      : (a || {});

    if (!o.path || typeof o.path !== 'string') throw new Error('addImage: 需要图片绝对路径');
    if (!pathModule.isAbsolute(o.path)) throw new Error(`addImage: 必须是绝对路径 → ${o.path}`);
    if (!fs.existsSync(o.path)) throw new Error(`addImage: 文件不存在 → ${o.path}`);

    let buf = fs.readFileSync(o.path);
    let kind = SketchEngine._magic(buf);
    let renderPath = o.path;
    let convertedFrom = null;
    // 以文件头为准：QQ / 微信等客户端常把 JPG 存成 .png 后缀（或反之），
    // 只要内容是 JPG / PNG 就接受；扩展名不参与判定，也不报错。
    if (kind !== 'png' && kind !== 'jpeg') {
      // 未知 / 不支持格式：本地有 ffmpeg 就先转成 PNG 再试一次
      const pngPath = SketchEngine.convertToPngWithFfmpeg(o.path, buf);
      if (pngPath) {
        buf = fs.readFileSync(pngPath);
        const kind2 = SketchEngine._magic(buf);
        if (kind2 === 'png') {
          convertedFrom = kind || pathModule.extname(o.path).replace('.', '').toLowerCase() || 'unknown';
          kind = 'png';
          renderPath = pngPath;
        }
      }
    }
    if (kind !== 'png' && kind !== 'jpeg') {
      const ext = pathModule.extname(o.path);
      const hint = SketchEngine.ffmpegAvailable() ? '（本地 ffmpeg 转换也失败了）' : '（本地无 ffmpeg，无法自动转换）';
      throw new Error(
        kind
          ? `addImage: 仅支持 JPG / PNG，该文件实际是 ${kind.toUpperCase()}（后缀 ${ext || '无'}）${hint} → ${o.path}`
          : `addImage: 文件内容不是有效的 JPG / PNG（后缀 ${ext || '无'}）${hint} → ${o.path}`,
      );
    }

    const img = new NapiImage();
    img.src = buf;
    const ow = img.width, oh = img.height;
    if (!ow || !oh) throw new Error(`addImage: 图片解码失败 → ${o.path}`);

    // 缩放后尺寸：优先 leftTop/rightBottom
    let w, h;
    if (o.leftTop && o.rightBottom) {
      w = Math.abs(o.rightBottom.x - o.leftTop.x);
      h = Math.abs(o.rightBottom.y - o.leftTop.y);
      if (!(w > 0) || !(h > 0)) throw new Error('addImage: leftTop / rightBottom 围成的宽高必须大于 0');
    } else if (o.width && o.height) {
      w = o.width; h = o.height;
    } else {
      w = ow; h = oh;
    }

    // 中心：优先 center，否则取 rect 中点
    let cx, cy;
    if (o.center) { cx = o.center.x; cy = o.center.y; }
    else if (o.leftTop && o.rightBottom) {
      cx = (o.leftTop.x + o.rightBottom.x) / 2;
      cy = (o.leftTop.y + o.rightBottom.y) / 2;
    } else throw new Error('addImage: 需要 center，或同时提供 leftTop 与 rightBottom');

    this._pushHistory();
    const rec = {
      id: o.id || `img${(this.doc.images?.length || 0) + 1}`,
      path: o.path,
      // 坐标/尺寸保持双精度（不取整）：导出高倍率时亚像素定位才不丢精度
      x: cx - w / 2,
      y: cy - h / 2,
      width: w,
      height: h,
      center: { x: cx, y: cy },
      leftTop: { x: cx - w / 2, y: cy - h / 2 },
      rightBottom: { x: cx + w / 2, y: cy + h / 2 },
      alpha: o.alpha != null ? o.alpha : 1,
      rotation: o.rotation || 0,
      layer: o.layer || 'paper',
      format: kind, // 来自文件头，未必与后缀一致（兼容 QQ 的 jpg 存成 .png）
      renderPath, // 实际用于解码的路径（经 ffmpeg 转换时指向临时 PNG）
      convertedFrom, // 非空表示原文件是未知格式、由 ffmpeg 转成 PNG
      naturalWidth: ow,
      naturalHeight: oh,
    };
    this.doc.images = this.doc.images || [];
    this.doc.images.push(rec);
    this._imageCache = this._imageCache || new Map();
    this._imageCache.set(renderPath, img);
    return rec;
  }

  removeImage(id) {
    this._pushHistory();
    const n = (this.doc.images || []).length;
    this.doc.images = (this.doc.images || []).filter((im) => im.id !== id);
    return n - this.doc.images.length;
  }

  clearImages() {
    this._pushHistory();
    const n = (this.doc.images || []).length;
    this.doc.images = [];
    return n;
  }

  /** 把 doc.images 里尚未加载的图片补进缓存（loadJSON 回放后再渲染） */
  _ensureImages() {
    this._imageCache = this._imageCache || new Map();
    for (const im of this.doc.images || []) {
      const key = im.renderPath || im.path;
      if (this._imageCache.has(key)) continue;
      try {
        let src = key;
        if (!fs.existsSync(src)) {
          // 临时 PNG 被系统清理了：用原文件重新转换
          const png = SketchEngine.convertToPngWithFfmpeg(im.path, null);
          if (!png) continue;
          src = png;
        }
        const img = new NapiImage();
        img.src = fs.readFileSync(src);
        this._imageCache.set(key, img);
      } catch { /* 文件缺失则跳过，不影响其余内容渲染 */ }
    }
  }

  _drawImages(ctx, layer) {
    const list = (this.doc.images || []).filter((im) => (im.layer || 'paper') === layer);
    if (!list.length) return;
    this._ensureImages();
    for (const im of list) {
      const img = this._imageCache.get(im.renderPath || im.path);
      if (!img) continue;
      const w = im.width, h = im.height;
      ctx.save();
      ctx.globalAlpha = im.alpha != null ? im.alpha : 1;
      ctx.imageSmoothingEnabled = true;
      if (im.rotation) {
        ctx.translate(im.center.x, im.center.y);
        ctx.rotate((im.rotation * Math.PI) / 180);
        ctx.drawImage(img, -w / 2, -h / 2, w, h);
      } else {
        ctx.drawImage(img, im.center.x - w / 2, im.center.y - h / 2, w, h);
      }
      ctx.restore();
    }
  }

  /** 列出已插入的图片 */
  listImages() {
    return (this.doc.images || []).map((im) => ({ id: im.id, path: im.path, center: { ...im.center }, width: im.width, height: im.height, layer: im.layer }));
  }

  /* ---------- 透明线框图层 ---------- */

  /**
   * 在指定色块 / 若干笔迹之上叠一层半透明线框，用来规划「这块要改成什么」。
   * 画在纸面、色块、线稿、橡皮全部之上，不参与橡皮擦除。
   * @param {{id?, blockId?, strokeIds?, points?, shape?, color?, alpha?, width?, dash?, outline?, label?}} o
   *        outline: 'hull'（默认，多边形外框）| 'bbox'（矩形外框）| 'band'（贴线轮廓）
   *        dash: 虚线段数组，如 [14, 10]
   */
  addOverlay(o) {
    this._pushHistory();
    const id = o.id || `o${(this.doc.overlays?.length || 0) + 1}`;
    const layer = {
      color: '#ef4444', alpha: 0.55, width: 4, outline: 'hull', dash: null,
      ...o, id,
    };
    this.doc.overlays = this.doc.overlays || [];
    this.doc.overlays.push(layer);
    return layer;
  }

  removeOverlay(id) {
    this._pushHistory();
    const before = this.doc.overlays.length;
    this.doc.overlays = this.doc.overlays.filter((o) => o.id !== id);
    return before - this.doc.overlays.length;
  }

  clearOverlays() {
    this._pushHistory();
    const n = (this.doc.overlays || []).length;
    this.doc.overlays = [];
    return n;
  }

  _overlayPath(o) {
    if (o.points && o.points.length >= 2) {
      const pseudo = { id: `#ovp:${o.id}`, strokeIds: [], fillMode: 'none' };
      const path = new Path2D();
      const segs = o.segments || Math.max(48, ((o.points.length - 1) * 24));
      for (let i = 0; i <= segs; i++) {
        const q = this._sample(o.points, o.shape || 'free', i / segs);
        if (i === 0) path.moveTo(q.x, q.y); else path.lineTo(q.x, q.y);
      }
      void pseudo;
      return path;
    }
    const strokeIds = o.strokeIds
      ? this._resolveIds(o.strokeIds)
      : (o.blockId ? (this.doc.blocks.find((b) => b.id === o.blockId)?.strokeIds || []) : []);
    const src = o.blockId ? this.doc.blocks.find((b) => b.id === o.blockId) : null;
    const outline = o.outline || 'hull';
    const pseudo = {
      id: `#ov:${o.id}`,
      strokeIds,
      // bbox 几何需要源块包围盒，缺失时 _buildBlockPath 会按笔迹重算
      bbox: outline === 'bbox' ? (src && src.bbox) || this._strokesBBox(this.doc.strokes.filter((x) => strokeIds.includes(x.id))) : undefined,
      fillMode: outline,
      fillPad: o.pad != null ? o.pad : outline === 'bbox' ? 0 : -(o.width || 4) / 2,
    };
    return this._buildBlockPath(pseudo);
  }

  _renderOverlays(ctx) {
    if (!this.doc.overlays || !this.doc.overlays.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'source-over';
    ctx.lineCap = 'butt';
    for (const o of this.doc.overlays) {
      const path = this._overlayPath(o);
      ctx.globalAlpha = o.alpha ?? 0.55;
      ctx.strokeStyle = o.color || '#ef4444';
      ctx.lineWidth = o.width || 4;
      if (o.dash) ctx.setLineDash(o.dash); else ctx.setLineDash([]);
      ctx.stroke(path);
      if (o.fill) {
        ctx.globalAlpha = (o.alpha ?? 0.55) * 0.35;
        ctx.fillStyle = o.color || '#ef4444';
        ctx.fill(path);
      }
      if (o.label) {
        try {
          ctx.setLineDash([]);
          ctx.globalAlpha = Math.min(1, (o.alpha ?? 0.55) + 0.3);
          ctx.fillStyle = o.color || '#ef4444';
          ctx.font = `${Math.round(this.dpi * 0.055)}px sans-serif`;
          const bb = o.blockId ? this.doc.blocks.find((b) => b.id === o.blockId)?.bbox : null;
          const lx = bb ? bb.minX : (o.points?.[0]?.x ?? 0);
          const ly = bb ? bb.minY - 8 : (o.points?.[0]?.y ?? 0) - 8;
          ctx.fillText(o.label, lx, ly);
        } catch { /* 无可用字体时跳过标注 */ }
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  /* ---------- 历史 ---------- */

  _pushHistory() {
    if (this.history.length >= this.maxHistory) this.history.shift();
    this.history.push(JSON.stringify(this.doc));
  }

  undo(n = 1) {
    for (let i = 0; i < n; i++) {
      const snap = this.history.pop();
      if (!snap) break;
      this.doc = JSON.parse(snap);
      this._fillCache.clear();
      this._sampleCache.clear();
    }
    this.render();
    return this;
  }

  /* ---------- 构建 API ---------- */

  addStroke(stroke) {
    this._pushHistory();
    const id = stroke.id || `s${this.doc.strokes.length + 1}`;
    const norm = {
      shape: stroke.shape || (stroke.points?.length > 4 ? 'free' : 'line'),
      ...stroke,
      width: stroke.width || [4, 4],
      alpha: stroke.alpha || [1, 1],
      id,
    };
    // fit：把手写原始点拟合成平滑控制点（EasiNote 风格）。
    //   shape 自动设为 'cr'（centripetal）；fit 参数固化，points 被替换为拟合结果。
    if (stroke.fit) {
      const opts = stroke.fit === true ? {} : stroke.fit;
      norm.points = this.fitCurve(stroke.points || [], opts);
      norm.shape = 'cr';
      norm.fit = opts; // 记录以便回放/审计
    }
    if (!Array.isArray(norm.width) || norm.width.length !== 2) norm.width = [norm.width, norm.width];
    if (!Array.isArray(norm.alpha) || norm.alpha.length !== 2) norm.alpha = [norm.alpha, norm.alpha];
    this.doc.strokes.push(norm);
    return this;
  }

  addEraser(eraser) {
    this._pushHistory();
    const id = eraser.id || `e${this.doc.erasers.length + 1}`;
    this.doc.erasers.push({ radius: 10, ...eraser, id });
    return this;
  }

  /** 开启纸纹叠加（传 null 关闭） */
  setPaperTexture({ alpha = 0.07, seed = 7 } = {}) {
    this.doc.paper = { alpha, seed };
    return this;
  }

  /* ---------- 序列化 ---------- */

  toJSON() {
    return JSON.stringify(this.doc, null, 2);
  }

  loadJSON(json) {
    this._pushHistory();
    const doc = typeof json === 'string' ? JSON.parse(json) : json;
    if (doc.meta && doc.meta.widthPx && doc.meta.heightPx &&
        (doc.meta.widthPx !== this.width || doc.meta.heightPx !== this.height)) {
      this._setupCanvas({ width: doc.meta.widthPx, height: doc.meta.heightPx, dpi: doc.meta.dpi || this.dpi, unit: 'px', background: doc.meta.background }, true);
    }
    this.doc = {
      meta: doc.meta || { dpi: this.dpi, paper: 'A4', version: '1.0' },
      strokes: (doc.strokes || []).map((s) => ({
        ...s,
        width: s.width || [4, 4],
        alpha: s.alpha || [1, 1],
      })),
      erasers: doc.erasers || [],
      blocks: doc.blocks || [],
      overlays: doc.overlays || [],
      images: doc.images || [],
      shapes: doc.shapes || [],
      paper: doc.paper || null,
    };
    this._fillCache.clear();
    this._sampleCache.clear();
    this.render();
    return this;
  }

  /** 确保落盘目标的父目录存在（相当于 mkdir -p），目录不存在时自动创建 */
  _ensureDir(filePath) {
    const dir = pathModule.dirname(filePath);
    if (dir && dir !== '.' && !fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  async save(path = 'sketch.json') {
    this._ensureDir(path);
    fs.writeFileSync(path, this.toJSON());
    return path;
  }

  /**
   * SSAA 超采样渲染：把整页放大 F 倍渲染到临时画布，再高质量缩小回原尺寸。
   * 这是游戏里最朴素也最有效的抗锯齿（Supersampling AA），对斜线/曲线阶梯、
   * 细笔断线都有效。内部用 ctx.setTransform 缩放，所有绘制代码无需改动。
   */
  _renderSSAA(F) {
    const w = this.width, h = this.height;
    const bigInk = createCanvas(w * F, h * F);
    const bigCanvas = createCanvas(w * F, h * F);
    const bic = bigInk.getContext('2d');
    const bcc = bigCanvas.getContext('2d');
    bic.scale(F, F);
    bic.lineCap = 'round';
    bic.lineJoin = 'round';
    bcc.scale(F, F);
    // 临时替换上下文（绘制代码全用逻辑坐标 this.width/height）
    const _ink = this.ink, _inkCtx = this.inkCtx, _canvas = this.canvas, _ctx = this.ctx;
    this.ink = bigInk; this.inkCtx = bic;
    this.canvas = bigCanvas; this.ctx = bcc;
    try {
      this.render();
    } finally {
      this.ink = _ink; this.inkCtx = _inkCtx;
      this.canvas = _canvas; this.ctx = _ctx;
    }
    // 高质量缩小回目标画布
    this.ctx.save();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.ctx.clearRect(0, 0, w, h);
    this.ctx.drawImage(bigCanvas, 0, 0, w, h);
    this.ctx.restore();
  }

  /** FXAA 后处理：对当前主画布像素做一次快速近似抗锯齿（游戏常用）。
   *  读 ImageData → 亮度边缘检测 + 沿边缘方向混合 → 写回。 */
  applyFXAA() {
    const ctx = this.ctx;
    const img = ctx.getImageData(0, 0, this.width, this.height);
    const out = fxaaFilter(img.data, this.width, this.height);
    img.data.set(out);
    ctx.putImageData(img, 0, 0);
    return this;
  }

  /** 文档内最大模糊半径（逻辑像素），分块渲染据此计算跨块采样 padding */
  _maxBlur() {
    let m = 0;
    for (const s of this.doc.strokes || []) if (s.blur > 0) m = Math.max(m, +s.blur);
    for (const s of this.doc.shapes || []) if (s.blur > 0) m = Math.max(m, +s.blur);
    return m;
  }

  /** 把任意尺寸画布按逻辑尺寸缩放贴回主画布，保持 engine.canvas 预览最新 */
  _syncPreviewFromCanvas(src) {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, this.width, this.height);
    ctx.restore();
  }

  /**
   * 按输出分辨率整幅渲染（CPU 双精度几何 → 可选 SSAA 超采样 → 缩放回 outW×outH）。
   * @param {number} outW 输出宽（像素）
   * @param {number} outH 输出高（像素）
   * @param {object} [opts] { ssaaFactor }
   */
  _renderOutputCanvas(outW, outH, opts = {}) {
    const F = Math.max(1, Math.round(Number(opts.ssaaFactor) || 1));
    const sw = outW * F, sh = outH * F;
    const out = createCanvas(outW, outH);
    const octx = out.getContext('2d');
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';

    const bigInk = createCanvas(sw, sh);
    const bigCanvas = createCanvas(sw, sh);
    const bic = bigInk.getContext('2d');
    const bcc = bigCanvas.getContext('2d');
    bic.lineCap = 'round'; bic.lineJoin = 'round';
    bcc.lineCap = 'round'; bcc.lineJoin = 'round';
    const sx = sw / this.width, sy = sh / this.height;
    bic.setTransform(sx, 0, 0, sy, 0, 0);
    bcc.setTransform(sx, 0, 0, sy, 0, 0);

    const _ink = this.ink, _inkCtx = this.inkCtx, _canvas = this.canvas, _ctx = this.ctx, _band = this._band;
    this.ink = bigInk; this.inkCtx = bic;
    this.canvas = bigCanvas; this.ctx = bcc;
    this._band = null;
    try {
      this.render();
    } finally {
      this.ink = _ink; this.inkCtx = _inkCtx;
      this.canvas = _canvas; this.ctx = _ctx;
      this._band = _band;
    }
    octx.drawImage(bigCanvas, 0, 0, outW, outH);
    return out;
  }

  /**
   * 分块渲染：只渲染输出行区间 [ry0, ry0+rh)（输出像素坐标），返回 outW×rh 画布。
   * 块内含跨块模糊所需的上下 padding，由调用方裁掉。
   */
  _renderBandCanvas(outW, ry0, rh, outH, opts = {}) {
    const F = Math.max(1, Math.round(Number(opts.ssaaFactor) || 1));
    const sw = outW * F, srcH = rh * F;
    const out = createCanvas(outW, rh);
    const octx = out.getContext('2d');
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';

    const sy0 = (ry0 / outH) * this.height;
    const sh = (rh / outH) * this.height;
    const sx = sw / this.width;
    const sy = srcH / sh;

    const inkCanvas = createCanvas(sw, srcH);
    const inkCtx = inkCanvas.getContext('2d');
    inkCtx.lineCap = 'round'; inkCtx.lineJoin = 'round';
    inkCtx.setTransform(sx, 0, 0, sy, 0, -sy0 * sy);
    const workCanvas = createCanvas(sw, srcH);
    const workCtx = workCanvas.getContext('2d');
    workCtx.lineCap = 'round'; workCtx.lineJoin = 'round';
    workCtx.setTransform(sx, 0, 0, sy, 0, -sy0 * sy);

    const _ink = this.ink, _inkCtx = this.inkCtx, _canvas = this.canvas, _ctx = this.ctx, _band = this._band;
    this.ink = inkCanvas; this.inkCtx = inkCtx;
    this.canvas = workCanvas; this.ctx = workCtx;
    this._band = { y0Log: sy0, hLog: sh };
    try {
      this.render();
    } finally {
      this.ink = _ink; this.inkCtx = _inkCtx;
      this.canvas = _canvas; this.ctx = _ctx;
      this._band = _band;
    }
    octx.drawImage(workCanvas, 0, 0, outW, rh);
    return out;
  }

  /**
   * 渲染 PNG。
   * opts:
   *   antialias  'none'|'fxaa'|'ssaa'|'ssaa+fxaa'
   *   ssaaFactor SSAA 倍数（默认 2）
   *   scale      输出缩放倍率（默认 1；与 dpi 二选一，dpi 优先换算为 scale）
   *   dpi        目标 dpi（如画布 300dpi 传 dpi:600 → scale=2）
   *   tileHeight 分块高度（输出像素）；传了就走分块流式写出，内存只占一块
   *   renderer   'cpu'（默认）| 'gpu'（headless Edge/Chrome + WebGL2，失败默认回退 CPU）
   *   fallback   GPU 失败是否回退 CPU（默认 true；false 时直接抛错）
   */
  async renderPNG(path = 'a4-sketch.png', opts = {}) {
    const aa = opts.antialias || this.antialias || 'none';
    const renderer = opts.renderer || 'cpu';
    this._ensureDir(path);

    if (renderer === 'gpu') {
      try {
        await gpuRenderPNG(this, path, { ...opts, antialias: aa });
        return path;
      } catch (err) {
        if (opts.fallback === false) throw err;
        // GPU 不可用或执行失败 → 回退 CPU 路径
      }
    }

    const F = (aa === 'ssaa' || aa === 'ssaa+fxaa')
      ? Math.max(1, Math.round(Number(opts.ssaaFactor || this.ssaaFactor || 2))) : 1;
    const fxaa = aa === 'fxaa' || aa === 'ssaa+fxaa';
    const scaleRaw = opts.scale != null ? Number(opts.scale)
      : (opts.dpi != null ? Number(opts.dpi) / (this.dpi || 300) : 1);
    const S = Number.isFinite(scaleRaw) && scaleRaw > 0 ? scaleRaw : 1;
    const outW = Math.max(1, Math.round(this.width * S));
    const outH = Math.max(1, Math.round(this.height * S));
    const tileH = opts.tileHeight != null ? Math.max(1, Math.round(Number(opts.tileHeight))) : outH;

    if (tileH >= outH) {
      const out = this._renderOutputCanvas(outW, outH, { ssaaFactor: F });
      if (fxaa) {
        const octx = out.getContext('2d');
        const img = octx.getImageData(0, 0, outW, outH);
        img.data.set(fxaaFilter(img.data, outW, outH));
        octx.putImageData(img, 0, 0);
      }
      fs.writeFileSync(path, out.toBuffer('image/png'));
      this._syncPreviewFromCanvas(out);
      return path;
    }

    // 分块流式写出：逐块渲染 → 可选 FXAA → 裁掉采样 padding → 追加 IDAT
    const blurPad = Math.ceil(this._maxBlur() * S * F * 3);
    const edgePad = fxaa ? 2 : 0;
    const pad = blurPad + edgePad;
    const fd = fs.openSync(path, 'w');
    const writer = new PngStreamWriter(fd, outW, outH);
    // 分块路径同步更新主画布预览：逐块把裁剪后的块缩放贴到主画布对应区域
    const previewCtx = this.ctx;
    if (previewCtx) {
      previewCtx.save();
      previewCtx.setTransform(1, 0, 0, 1, 0, 0);
      previewCtx.clearRect(0, 0, this.width, this.height);
      previewCtx.imageSmoothingEnabled = true;
      previewCtx.imageSmoothingQuality = 'high';
      previewCtx.restore();
    }
    try {
      for (let ty = 0; ty < outH; ty += tileH) {
        const th = Math.min(tileH, outH - ty);
        const ry0 = Math.max(0, ty - pad);
        const ry1 = Math.min(outH, ty + th + pad);
        const rh = ry1 - ry0;
        const bandCanvas = this._renderBandCanvas(outW, ry0, rh, outH, { ssaaFactor: F });
        const bctx = bandCanvas.getContext('2d');
        let data = bctx.getImageData(0, 0, outW, rh).data;
        if (fxaa) data = fxaaFilter(data, outW, rh);
        const top = ty - ry0;
        const crop = new Uint8ClampedArray(outW * th * 4);
        crop.set(data.subarray(top * outW * 4, (top + th) * outW * 4));
        await writer.writeBand(crop, outW, th);
        if (previewCtx) {
          const tile = createCanvas(outW, th);
          const tctx = tile.getContext('2d');
          const img = tctx.createImageData(outW, th);
          img.data.set(crop);
          tctx.putImageData(img, 0, 0);
          const py = (ty / outH) * this.height;
          const ph = (th / outH) * this.height;
          previewCtx.save();
          previewCtx.setTransform(1, 0, 0, 1, 0, 0);
          previewCtx.drawImage(tile, 0, 0, outW, th, 0, py, this.width, ph);
          previewCtx.restore();
        }
      }
      await writer.end();
    } catch (err) {
      writer.abort();
      throw err;
    }
    return path;
  }
}

SketchEngine._texCache = new Map();
export { DSU };

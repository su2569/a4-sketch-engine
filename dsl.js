// dsl.js — JSON 命令 DSL 执行器
// 把「一组平铺参数的 JSON 操作」映射到 SketchEngine 方法，供 CLI / MCP / 脚本共用。
//
// 操作格式：{ "op": "<操作名>", ...参数 }（参数平铺，op 为保留字）
// 动作类操作返回 { id | path | ... }；查询类操作直接返回引擎数据。
// 任何失败都会带结构化错误 { code, message, hint }，hint 告诉调用方（AI）如何修正。

import fs from 'fs';
import pathModule from 'path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { vectorizeImage, readShapes } from './vectorize.js';

/** DSL 支持的全部操作名（顺序即展示顺序） */
export const OP_LIST = [
  // 内容构建
  'addStroke', 'addEraser', 'addShape', 'addOverlay', 'addImage', 'addSVG',
  // 形状按索引编辑
  'editShapes',
  // 位图矢量化
  'vectorizeImage',
  // 分块与填色
  'autoDetectBlocks', 'fillBlock', 'undoFill', 'clearFills', 'undo',
  // 线条后期处理
  'recolorStrokes', 'hideStrokes', 'restoreStrokes', 'removeStrokes',
  // 画布与渲染
  'setBackground', 'resize', 'setPaperTexture', 'renderPNG',
  // 查询
  'listIds', 'listShapes', 'canvasInfo', 'hitTest',
];

/** 构造带 code/hint 的业务错误 */
export function fail(code, message, hint) {
  const e = new Error(message);
  e.code = code;
  if (hint) e.hint = hint;
  return e;
}

const lastId = (arr) => (arr.length ? arr[arr.length - 1].id : null);
const stripOp = (a) => { const { op, ...rest } = a; return rest; };

/**
 * 生成矢量化用的模糊底图（降采样再放大），垫在纸层填住形状缝隙。
 * 结果按 cacheFile 命名缓存，同参数重复矢量化不会反复生成。
 * @param {string} srcFile 源图
 * @param {{W:number,H:number,cacheFile:string}} vec 矢量化结果
 * @param {string} cacheDir 缓存目录
 * @param {number} div 降采样倍数（越小越锐利）
 * @returns {string} 底图绝对路径
 */
async function makeUnderlay(srcFile, vec, cacheDir, div) {
  const up = pathModule.join(cacheDir, `underlay${div}-${pathModule.basename(vec.cacheFile, '.json')}.png`);
  if (fs.existsSync(up)) return up;
  fs.mkdirSync(cacheDir, { recursive: true });
  const { W, H } = vec;
  const img = await loadImage(fs.readFileSync(srcFile));
  const w2 = Math.max(2, Math.round(W / div)), h2 = Math.max(2, Math.round(H / div));
  const small = createCanvas(w2, h2);
  const sc = small.getContext('2d');
  sc.imageSmoothingEnabled = true; sc.imageSmoothingQuality = 'high';
  sc.drawImage(img, 0, 0, w2, h2);
  const big = createCanvas(W, H);
  const bc = big.getContext('2d');
  bc.imageSmoothingEnabled = true; bc.imageSmoothingQuality = 'high';
  bc.drawImage(small, 0, 0, W, H);
  fs.writeFileSync(up, big.toBuffer('image/png'));
  return up;
}

/** op 名 → 处理函数。返回值合入 result；抛错进入统一错误序列化。 */
const HANDLERS = {
  // ---------- 内容构建 ----------
  addStroke: async (e, a) => {
    if (!Array.isArray(a.points) || a.points.length === 0) {
      throw fail('INVALID_ARGS', 'addStroke 需要 points 数组', '示例: {"op":"addStroke","points":[{"x":100,"y":100},{"x":300,"y":200}],"width":6}');
    }
    e.addStroke(stripOp(a));
    return { id: lastId(e.doc.strokes) };
  },
  addEraser: async (e, a) => {
    e.addEraser(stripOp(a));
    return { id: lastId(e.doc.erasers) };
  },
  addShape: async (e, a) => {
    if ((!Array.isArray(a.points) || a.points.length === 0) && !a.d) {
      throw fail('INVALID_ARGS', 'addShape 需要 points 数组或 d 路径', '示例: {"op":"addShape","id":"skirt","points":[...],"fill":"#db2777"} 或 {"op":"addShape","d":"M0 0 L100 0 L100 100 Z","fill":"#f00"}');
    }
    const shape = e.addShape(stripOp(a));
    return { id: shape.id };
  },
  addOverlay: async (e, a) => {
    e.addOverlay(stripOp(a));
    return { id: lastId(e.doc.overlays) };
  },
  addImage: async (e, a) => {
    if (!a.path) throw fail('INVALID_ARGS', 'addImage 需要 path 字段', '传入图片绝对路径，仅支持 JPG/PNG（其他格式需本地 ffmpeg 兜底转换）');
    if (!fs.existsSync(a.path)) {
      throw fail('IMAGE_NOT_FOUND', `图片不存在: ${a.path}`, '确认路径正确；注意 MCP/脚本场景下相对路径基于当前工作目录解析');
    }
    e.addImage(stripOp(a));
    return { id: lastId(e.doc.images) };
  },
  addSVG: async (e, a) => {
    if (!a.path && !a.svg) {
      throw fail('INVALID_ARGS', 'addSVG 需要 path 或 svg 字段', 'path 传 SVG 文件绝对路径；或 svg 直接传 SVG 字符串（以 < 开头）');
    }
    const source = a.path || a.svg;
    if (a.path && !fs.existsSync(a.path)) {
      throw fail('SVG_NOT_FOUND', `SVG 文件不存在: ${a.path}`, '确认路径正确；相对路径基于当前工作目录解析');
    }
    const res = e.addSVG(a.path ? pathModule.resolve(a.path) : a.svg, {
      fit: a.fit, width: a.width, height: a.height,
      scale: a.scale, offset: a.offset,
      precision: a.precision, layer: a.layer,
      replace: a.replace === true, idPrefix: a.idPrefix,
    });
    return { shapes: res.shapes, width: res.width, height: res.height, warnings: res.warnings, ids: res.ids };
  },
  editShapes: async (e, a) => {
    if (!Array.isArray(a.edits) || a.edits.length === 0) {
      throw fail('INVALID_ARGS', 'editShapes 需要非空 edits 数组', '示例: {"op":"editShapes","edits":[{"index":0,"remove":1},{"index":1,"operations":[{"d":"M...","fill":"#f00"}]},{"from":2,"to":0}]}');
    }
    const res = e.editShapes(a.edits, { layer: a.layer });
    return { count: res.count, edits: res.edits };
  },

  // ---------- 位图矢量化 ----------
  /* 把一张位图整体转成上万个 shape 铺到画布上（照片/插画复刻）。
   * 关键点：上万形状若逐步压栈，history 会把整份 doc 序列化上万次直接卡死，
   * 所以这里临时接管 _pushHistory 为 no-op，结束时只压一次快照。 */
  vectorizeImage: async (e, a, ctx) => {
    if (!a.path) {
      throw fail('INVALID_ARGS', 'vectorizeImage 需要 path 字段', '传入源图绝对路径，例: {"op":"vectorizeImage","path":"C:/pic.png"}');
    }
    if (!fs.existsSync(a.path)) {
      throw fail('IMAGE_NOT_FOUND', `源图不存在: ${a.path}`, '确认路径正确；相对路径基于当前工作目录解析');
    }
    const cacheDir = ctx.cacheDir || '.cache';
    const opts = {
      colors: a.colors, median: a.median, minArea: a.minArea,
      quantCycles: a.quantCycles, gcEvery: a.gcEvery, strokeMin: a.strokeMin,
    };
    const vec = await vectorizeImage(a.path, cacheDir, opts, {
      log: ctx.log, force: a.force === true, reuseCache: a.cache !== false,
    });

    /* 形状坐标是源图像素，必须与画布尺寸一致才不会错位。
     * 默认 fit='resize'：把画布改成源图尺寸（保持 1:1，最忠实）。
     * fit='none'：调用方自己保证尺寸一致，否则形状会越界/缩在一角。 */
    const fit = a.fit || 'resize';
    if (fit === 'resize' && (e.width !== vec.W || e.height !== vec.H)) {
      e.resize({ width: vec.W, height: vec.H, unit: 'px' });
    }

    // 默认不描边：实测无描边比 1px 同色描边更贴近原图（MAE 3.87 vs 4.26），
    // 描边会把色块边界外扩一圈形成深色毛边。需要封缝可显式传 strokeWidth:1。
    const strokeWidth = a.strokeWidth != null ? +a.strokeWidth : 0;
    const strokeUnder = a.strokeUnder === true && strokeWidth > 0;
    const layer = a.layer || 'ink';
    const replace = a.replace !== false; // 默认清空已有形状，避免叠加成黑块

    /* 整批形状只压一次历史：上万形状若逐个压栈，history 会把整份 doc 序列化上万次直接卡死。
     * 必须在清空/新增之前压栈（压的是修改前快照），否则 undo 无效。
     * resize 会清空撤销栈，所以放在 resize 之后。 */
    const origPush = e._pushHistory;
    origPush.call(e);
    e._pushHistory = () => {};
    const t0 = Date.now();
    let i = 0;
    if (replace) {
      e.doc.shapes = [];
      e._fillCache?.clear?.();
      // 同时清掉上一次矢量化垫的底图，否则重复矢量化会叠多层
      e.doc.images = (e.doc.images || []).filter((im) => im.layer !== 'paper' || !im._vecUnderlay);
    }

    try {
      /* 缝隙填充：相邻形状边界存在 <1px 不重合缝，白纸背景会让缝以密集白点显形。
       * gapFill='blur'（默认）把源图降采样再放大成模糊底图垫在纸层，
       * 缝隙露出局部近似色而非纸白；'dominant' 用主色；'white' 不垫（旧行为）。 */
      const gapFill = a.gapFill || 'blur';
      if (gapFill === 'blur') {
        const div = Math.max(1, +(a.underlayDiv || 2));
        const up = await makeUnderlay(a.path, vec, cacheDir, div);
        const rec = e.addImage({ path: up, center: { x: vec.W / 2, y: vec.H / 2 }, layer: 'paper' });
        // addImage 只复制固定字段，自定义标记要补在返回的记录上（它就是 doc.images 里的同一对象）
        if (rec) rec._vecUnderlay = true;
      } else if (gapFill === 'dominant') {
        e.setBackground(vec.dominantHex);
      }

      if (strokeUnder) {
        // 双通道：同色描边单独一批、全部垫在填色之下，只从缝隙露出，不压住邻近色块
        let j = 0;
        for (const s of readShapes(vec.cacheFile)) {
          // v12 合并后每色一条路径，无逐形状描边开关，统一走描边批
          e.addShape({ id: `su${j}`, d: s.d, fill: null, stroke: s.fill, strokeWidth, z: j, layer });
          j++;
        }
        let k = 0;
        for (const s of readShapes(vec.cacheFile)) {
          e.addShape({ id: `sh${k}`, d: s.d, fill: s.fill, z: j + k, layer });
          k++;
        }
        i = k;
      } else {
        for (const s of readShapes(vec.cacheFile)) {
          const def = { id: `sh${i}`, d: s.d, fill: s.fill, z: i, layer };
          // v12 合并后无逐形状描边开关，显式 strokeWidth>0 时统一挂同色描边
          if (strokeWidth > 0) { def.stroke = s.fill; def.strokeWidth = strokeWidth; }
          e.addShape(def);
          i++;
        }
      }
    } finally {
      e._pushHistory = origPush;
    }

    return {
      shapes: i, colors: vec.colors, width: vec.W, height: vec.H,
      ms: Date.now() - t0, cached: vec.cached, cacheFile: vec.cacheFile,
    };
  },

  // ---------- 分块与填色 ----------
  autoDetectBlocks: async (e, a) => {
    e.autoDetectBlocks(a.tolerance ?? 30, a.prefix ?? 'B', a.opts || {});
    return { blocks: e.listIds().blocks };
  },
  fillBlock: async (e, a) => {
    if (!a.blockId) throw fail('INVALID_ARGS', 'fillBlock 需要 blockId', '先用 {"op":"autoDetectBlocks"} 分块，或查看 {"op":"listIds"} 返回的 blocks');
    e.fillBlock(a.blockId, a.color, a.alpha ?? 0.35, a.mode ?? 'band', { pad: a.pad, history: a.history });
    return null;
  },
  undoFill: async (e, a) => { e.undoFill(a.blockId); return null; },
  clearFills: async (e) => { e.clearFills(); return null; },
  undo: async (e, a) => { e.undo(a.n ?? 1); return null; },

  // ---------- 线条后期 ----------
  recolorStrokes: async (e, a) => {
    if (a.target === undefined || !a.color) throw fail('INVALID_ARGS', 'recolorStrokes 需要 target 和 color', 'target 可传编号数组 ["s1","s3"]、单个 "s1" 或块编号 "B1"（自动展开块内全部线）');
    e.recolorStrokes(a.target, a.color);
    return null;
  },
  hideStrokes: async (e, a) => { e.hideStrokes(a.target, a.paperColor); return null; },
  restoreStrokes: async (e, a) => { e.restoreStrokes(a.target); return null; },
  removeStrokes: async (e, a) => { e.removeStrokes(a.target); return null; },

  // ---------- 画布与渲染 ----------
  setBackground: async (e, a) => { e.setBackground(a.color ?? '#ffffff'); return null; },
  resize: async (e, a) => { e.resize(stripOp(a)); return { info: e.canvasInfo() }; },
  setPaperTexture: async (e, a) => { e.setPaperTexture({ alpha: a.alpha, seed: a.seed }); return null; },
  renderPNG: async (e, a, ctx) => {
    const p = ctx.resolveOut(a.out, 'out/render.png');
    await e.renderPNG(p, {
      antialias: a.antialias, ssaaFactor: a.ssaaFactor,
      scale: a.scale, dpi: a.dpi, tileHeight: a.tileHeight,
      renderer: a.renderer, fallback: a.fallback,
    });
    return { path: p };
  },

  // ---------- 查询 ----------
  listIds: async (e) => e.listIds(),
  listShapes: async (e) => e.listShapes(),
  canvasInfo: async (e) => e.canvasInfo(),
  hitTest: async (e, a) => {
    if (typeof a.x !== 'number' || typeof a.y !== 'number') throw fail('INVALID_ARGS', 'hitTest 需要 x / y 数字坐标', '画布坐标系为像素，左上角为原点；画布尺寸见 canvasInfo');
    return e.hitTest(a.x, a.y);
  },
};

/** 把引擎/DSL 抛出的错误序列化为 { code, message, hint }，并尽量补充可用资源清单 */
function serializeError(err, engine) {
  const msg = String(err && err.message || err);
  let code = err && err.code;
  let hint = err && err.hint;
  if (!code) {
    if (/块 \S+ 不存在/.test(msg)) {
      code = 'BLOCK_NOT_FOUND';
      hint = `可用块: ${engine.listIds().blocks.join(', ') || '（还没有块，先执行 {"op":"autoDetectBlocks"}）'}`;
    } else if (/形状.*不存在|不存在.*形状/.test(msg)) {
      code = 'SHAPE_NOT_FOUND';
      const ids = engine.listShapes().map((s) => s.id);
      hint = `可用形状: ${ids.join(', ') || '（无）'}`;
    } else if (/底色格式|颜色/.test(msg)) {
      code = 'INVALID_COLOR';
      hint = '支持 #RGB / #RRGGBB / #RRGGBBAA / 颜色名 / rgb() / rgba() / transparent';
    } else {
      code = 'OP_ERROR';
    }
  }
  return { code, message: msg, ...(hint ? { hint } : {}) };
}

/**
 * 按顺序执行 ops。首个失败即停止（除非 opts.continueOnError），返回逐操作结果。
 * @param {SketchEngine} engine
 * @param {Array<{op:string}>} ops
 * @param {object} ctx { resolveOut(out, def) → 绝对路径 }
 * @returns {{ok:boolean, results:Array, failed?:number}}
 */
export async function executeOps(engine, ops, ctx = {}) {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw fail('INVALID_ARGS', 'ops 必须是非空数组', '示例: [{"op":"addStroke","points":[{"x":0,"y":0},{"x":100,"y":100}]},{"op":"renderPNG"}]');
  }
  if (!ctx.resolveOut) ctx.resolveOut = (out, def = 'render.png') => out || def;
  const results = [];
  const continueOnError = ctx.continueOnError === true;
  let firstFailed;
  for (let i = 0; i < ops.length; i++) {
    const raw = ops[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || typeof raw.op !== 'string') {
      results.push({ i, op: null, ok: false, error: { code: 'INVALID_OP', message: `第 ${i + 1} 个操作不是含 op 字段的对象`, hint: `可用 op: ${OP_LIST.join(', ')}` } });
      if (firstFailed === undefined) firstFailed = i;
      if (!continueOnError) return { ok: false, results, failed: i };
      continue;
    }
    const { op, ...args } = raw;
    const handler = HANDLERS[op];
    if (!handler) {
      results.push({ i, op, ok: false, error: { code: 'UNKNOWN_OP', message: `未知操作: ${op}`, hint: `可用 op: ${OP_LIST.join(', ')}` } });
      if (firstFailed === undefined) firstFailed = i;
      if (!continueOnError) return { ok: false, results, failed: i };
      continue;
    }
    try {
      const value = await handler(engine, args, ctx);
      results.push({ i, op, ok: true, ...(value ? { result: value } : {}) });
    } catch (err) {
      results.push({ i, op, ok: false, error: serializeError(err, engine) });
      if (firstFailed === undefined) firstFailed = i;
      if (!continueOnError) return { ok: false, results, failed: i };
    }
  }
  if (firstFailed !== undefined) return { ok: false, results, failed: firstFailed };
  return { ok: true, results };
}

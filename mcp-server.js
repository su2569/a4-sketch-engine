#!/usr/bin/env node
// mcp-server.js — a4-sketch 的 MCP stdio 服务
// 任意支持 MCP 的 AI Agent（如 Claude Desktop、通用 Agent 客户端）开箱即用：
//   { "command": "node", "args": ["<本文件绝对路径>", "--home", "<画布工作区>"] }
// 工具面按「粗粒度、少往返」设计：canvas_draw 一次调用可执行整批操作；
// canvas_render 返回图片内容，让 AI 画完能"看到"自己的图，形成自纠错闭环。
// 错误一律 isError:true + 结构化 JSON（code/message/hint），hint 教 AI 如何修正。

import fs from 'fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createCanvas } from '@napi-rs/canvas';
import { CanvasManager } from './canvas-manager.js';
import { fail } from './dsl.js';

const PKG = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

/** --home <目录>（默认 ./canvases 或 A4_SKETCH_HOME） */
function pickHome() {
  const i = process.argv.indexOf('--home');
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const mgr = new CanvasManager(pickHome());

/** 统一包装：成功 → JSON 文本（handler 已构造 MCP content 时直接透传）；失败 → isError + 结构化错误（含 hint） */
const wrap = (fn) => async (args) => {
  try {
    const data = await fn(args);
    if (data && Array.isArray(data.content)) return data;
    return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (err) {
    return {
      isError: true,
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok: false,
          error: {
            code: err.code || 'OP_ERROR',
            message: String(err.message || err),
            ...(err.hint ? { hint: err.hint } : {}),
            ...(err.details ? { details: err.details } : {}),
          },
        }),
      }],
    };
  }
};

const server = new McpServer({ name: 'a4-sketch', version: PKG.version });

/** 工具名 → 内部实现与参数 schema（canvas_sequence 顺序调用其他工具时复用同一份实现） */
const TOOL_IMPL = new Map();
const tool = (name, desc, schema, impl) => {
  TOOL_IMPL.set(name, { schema, impl });
  server.tool(name, desc, schema, wrap(impl));
};

/* ---------- 画布生命周期 ---------- */

tool('canvas_new',
  '新建画布，返回唯一编号（cv_ 开头）。paper/宽高二选一；别名 alias 可选（全局唯一）。',
  {
    paper: z.enum(['A3', 'A4', 'A5', 'A6', 'letter']).optional().describe('纸型，默认 A4'),
    dpi: z.number().optional().describe('渲染精度，默认 300；预览/调试建议 72~150 提速'),
    width: z.number().optional().describe('像素宽（与 paper 二选一）'),
    height: z.number().optional().describe('像素高'),
    unit: z.string().optional().describe('宽高单位 px/mm/cm/in/pt，默认 px'),
    landscape: z.boolean().optional().describe('横版'),
    background: z.string().optional().describe('底色，如 #ffffff / #ffffff80 / transparent'),
    alias: z.string().optional().describe('人类可读别名，如 "草图-1"'),
  },
  wrap(async (a) => ({ ok: true, canvas: mgr.create(a) })));

tool('canvas_list',
  '列出全部画布（编号、别名、尺寸、创建/更新时间）。',
  {},
  wrap(async () => ({ ok: true, canvases: mgr.list() })));

tool('canvas_delete',
  '删除画布（目录与注册表一并移除，不可恢复）。',
  { canvas: z.string().describe('画布编号或别名') },
  wrap(async ({ canvas }) => ({ ok: true, ...mgr.remove(canvas) })));

tool('canvas_alias',
  '设置或清除画布别名。name 为 "-" 表示清除。',
  { canvas: z.string().describe('画布编号或别名'), name: z.string().describe('新别名，"-" 清除') },
  wrap(async ({ canvas, name }) => {
    const record = name === '-' ? mgr.clearAlias(canvas) : mgr.setAlias(canvas, name);
    return { ok: true, canvas: record };
  }));

/* ---------- 内容操作 ---------- */

tool('canvas_draw',
  '在画布上按顺序执行一批 DSL 操作并自动持久化。首个失败即停止并返回逐操作结果。'
  + '常用 op: addStroke(画线,points必填) / autoDetectBlocks(分块) / fillBlock(填色,blockId+color) / addShape(精确形状) / addSVG(导入SVG,path或svg) / editShapes(按索引编辑形状) / addOverlay(线框) / addImage(插图,path必填) / vectorizeImage(位图矢量化,path必填) '
  + '/ recolorStrokes / hideStrokes / removeStrokes / undo / setBackground / renderPNG(落盘,不返回图) / listIds(查询)。'
  + '典型流程: addStroke → autoDetectBlocks → fillBlock → renderPNG；或 vectorizeImage → renderPNG。',
  {
    canvas: z.string().describe('画布编号或别名'),
    ops: z.array(z.record(z.unknown())).min(1).describe('操作数组，每项形如 {"op":"addStroke","points":[{"x":100,"y":100},{"x":300,"y":200}],"width":6,"color":"#1a2029"}'),
  },
  wrap(async ({ canvas, ops }) => {
    const res = await mgr.exec(canvas, ops);
    if (res.ok === false) {
      const bad = res.results.find((r) => !r.ok);
      const e = fail(bad.error.code, `第 ${res.failed + 1} 步 op=${bad.op} 失败: ${bad.error.message}`, bad.error.hint);
      e.details = { canvas: res.canvas, failed: res.failed, results: res.results };
      throw e;
    }
    return { ...res, okCount: res.results.filter((r) => r.ok).length };
  }));

tool('canvas_render',
  '渲染画布并返回图片（AI 可视反馈）。全尺寸 PNG 落盘到画布 out/ 目录；返回给模型的预览图等比缩小以省 token。'
  + '支持高分辨率导出（scale/dpi）、分块流式渲染（tileHeight）与 GPU 后端（renderer=gpu，失败默认回退 CPU）。',
  {
    canvas: z.string().describe('画布编号或别名'),
    antialias: z.enum(['none', 'fxaa', 'ssaa', 'ssaa+fxaa']).optional().describe('抗锯齿，默认画布设置'),
    ssaaFactor: z.number().int().min(1).max(8).optional().describe('SSAA 倍数，默认画布设置（通常 2）'),
    scale: z.number().positive().optional().describe('导出缩放倍数（与 dpi 二选一，默认 1）'),
    dpi: z.number().positive().optional().describe('导出 DPI（按纸型物理尺寸换算，优先于 scale）'),
    tileHeight: z.number().int().min(64).optional().describe('分块流式渲染的块高（像素）；不传或 >= 输出高度则整幅渲染'),
    renderer: z.enum(['cpu', 'gpu']).optional().describe('渲染后端，默认 cpu；gpu 需本机 Chromium/Edge'),
    fallback: z.boolean().optional().describe('renderer=gpu 失败时是否回退 CPU，默认 true'),
    previewWidth: z.number().int().min(64).max(2048).optional().describe('预览图宽度，默认 1024'),
  },
  wrap(async ({ canvas, antialias, ssaaFactor, scale, dpi, tileHeight, renderer, fallback, previewWidth }) => {
    const { engine, record } = mgr.get(canvas);
    const r = await mgr.render(record.id, { antialias, ssaaFactor, scale, dpi, tileHeight, renderer, fallback });
    const pw = Math.min(previewWidth || 1024, engine.width);
    let data;
    if (pw >= engine.width) {
      data = engine.canvas.toBuffer('image/png').toString('base64');
    } else {
      const ph = Math.max(1, Math.round((engine.height / engine.width) * pw));
      const c2 = createCanvas(pw, ph);
      const ctx = c2.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(engine.canvas, 0, 0, pw, ph);
      data = c2.toBuffer('image/png').toString('base64');
    }
    return {
      content: [
        { type: 'image', data, mimeType: 'image/png' },
        { type: 'text', text: JSON.stringify({ ok: true, canvas: record.id, path: r.path, widthPx: engine.width, heightPx: engine.height, previewWidth: pw }) },
      ],
    };
  }));

tool('canvas_query',
  '画布全量状态：元信息、全部可用编号（笔迹/块/线框）、形状清单。填色前先用它查看有哪些块。',
  { canvas: z.string().describe('画布编号或别名') },
  wrap(async ({ canvas }) => ({ ok: true, ...mgr.query(canvas) })));

/* ---------- 位图矢量化 ---------- */

tool('canvas_vectorize',
  '把一张位图（照片/插画/截图）整体矢量化成按色合并的 shape 铺到画布上（每色一条 SVG 路径 + 一个填充色），画布自动改成源图尺寸。'
  + '这是"图片转可编辑矢量"的唯一入口：像素边界平铺，相邻色块共享整数边界、几何误差为零，MAE 就等于纯量化误差（64 色约 0.6~2.5，512 色约 1.3~2.4）。'
  + '耗时随像素数增长（100 万像素约 2~4 秒），同参数第二次调用走缓存秒回。',
  {
    canvas: z.string().describe('画布编号或别名'),
    path: z.string().describe('源图绝对路径（JPG/PNG/WebP）'),
    colors: z.number().int().min(2).max(4096).optional().describe('调色板色数，默认 512；512 比 256 明显更贴近原图，代价是形状数约 +20%'),
    median: z.number().int().min(0).max(9).optional().describe('中值滤波核，默认 0=关闭（v12 平铺方案下滤波会抹 1~2px 细节反而抬高 MAE）；3/5 仅在需要平滑时显式传'),
    minArea: z.number().min(0).optional().describe('丢弃像素数小于该值的连通分量，默认 1（实测最佳）；调大会把细节并进邻色'),
    quantCycles: z.number().int().min(1).max(16).optional().describe('k-means 精修轮数，默认 4'),
    strokeMin: z.number().min(0).optional().describe('兼容保留字段（v12 合并后无逐形状描边开关，不生效）'),
    strokeWidth: z.number().min(0).optional().describe('同色描边宽度，默认 0=不描边（实测最像原图）；1=同色描边封缝，2=更实但碎点更明显'),
    strokeUnder: z.boolean().optional().describe('描边双通道：描边单独一批垫在填色之下，只从缝隙露出（需 strokeWidth>0）'),
    layer: z.enum(['ink', 'top']).optional().describe('形状所在图层，默认 ink'),
    gapFill: z.enum(['blur', 'dominant', 'white']).optional().describe('缝隙填充，默认 blur（源图降采样垫纸层，缝隙露近似色而非纸白）'),
    underlayDiv: z.number().int().min(1).max(32).optional().describe('模糊底图降采样倍数，默认 2（越小越锐利）'),
    fit: z.enum(['resize', 'none']).optional().describe('resize=画布改成源图尺寸（默认，1:1 最忠实）；none=保持画布尺寸，需自行保证一致'),
    replace: z.boolean().optional().describe('是否先清空画布已有形状，默认 true'),
    force: z.boolean().optional().describe('忽略缓存重新矢量化'),
    cache: z.boolean().optional().describe('是否读写缓存，默认 true'),
  },
  wrap(async ({ canvas, ...a }) => {
    const res = await mgr.exec(canvas, [{ op: 'vectorizeImage', ...a }], {
      log: (m) => process.stderr.write(`[a4-sketch] ${m}\n`),
    });
    if (res.ok === false) {
      const bad = res.results.find((r) => !r.ok);
      const e = fail(bad.error.code, `矢量化失败 op=${bad.op}: ${bad.error.message}`, bad.error.hint);
      e.details = { canvas: res.canvas, results: res.results };
      throw e;
    }
    return { ok: true, canvas: res.canvas, ...res.results[0].result };
  }));

/* ---------- SVG 导入与形状索引编辑 ---------- */

tool('canvas_svg',
  '导入 SVG（文件或字符串）为可编辑形状。默认 fit=resize 把画布改成 SVG 尺寸；fit=none 保持画布大小按 scale/offset 映射。'
  + '整批导入只压一次历史，可一次 undo 撤销。返回导入形状数与 warnings（不支持的元素会列在里面）。',
  {
    canvas: z.string().describe('画布编号或别名'),
    path: z.string().optional().describe('SVG 文件绝对路径（与 svg 二选一）'),
    svg: z.string().optional().describe('SVG 字符串（以 < 开头，与 path 二选一）'),
    fit: z.enum(['resize', 'none']).optional().describe('resize=画布改成 SVG 尺寸（默认）；none=保持画布尺寸，按 scale/offset 映射'),
    width: z.number().optional().describe('fit=resize 时的目标画布宽（像素，默认按 SVG 自然尺寸）'),
    height: z.number().optional().describe('fit=resize 时的目标画布高（像素）'),
    scale: z.number().optional().describe('fit=none 时的缩放（默认 1）'),
    offset: z.object({ x: z.number(), y: z.number() }).optional().describe('fit=none 时的偏移（像素）'),
    precision: z.number().int().min(0).max(17).optional().describe('路径数值小数位，默认 2；最大 17（双精度全保留）'),
    layer: z.enum(['ink', 'top']).optional().describe('导入形状所在图层，默认 ink'),
    replace: z.boolean().optional().describe('是否先清空画布已有形状，默认 false'),
    idPrefix: z.string().optional().describe('生成形状 id 前缀，默认 svg'),
  },
  wrap(async ({ canvas, ...a }) => {
    const res = await mgr.exec(canvas, [{ op: 'addSVG', ...a }]);
    if (res.ok === false) {
      const bad = res.results.find((r) => !r.ok);
      const e = fail(bad.error.code, `SVG 导入失败: ${bad.error.message}`, bad.error.hint);
      e.details = { canvas: res.canvas, results: res.results };
      throw e;
    }
    return { ok: true, canvas: res.canvas, ...res.results[0].result };
  }));

tool('canvas_edit',
  '按索引编辑形状（pen_edit 风格）：插入 / 删除 / 替换 / 调整叠放顺序。索引是目标图层内按 z 的绘制顺序（0 在最下，canvas_query 返回的 shapes[].index 即此值）。'
  + '每条编辑形如 {index, remove?, operations?} 或 {from, to}；先整体校验再应用，任一失败整批不生效。',
  {
    canvas: z.string().describe('画布编号或别名'),
    layer: z.enum(['ink', 'top']).optional().describe('编辑哪个图层，默认 ink'),
    edits: z.array(z.record(z.unknown())).min(1).max(200).describe('编辑数组，每项 {index,remove?,operations?} 或 {from,to}；index/from/to 为层内 0 基整数'),
  },
  wrap(async ({ canvas, edits, layer }) => {
    const res = await mgr.exec(canvas, [{ op: 'editShapes', edits, layer }]);
    if (res.ok === false) {
      const bad = res.results.find((r) => !r.ok);
      const e = fail(bad.error.code, `形状编辑失败: ${bad.error.message}`, bad.error.hint);
      e.details = { canvas: res.canvas, results: res.results };
      throw e;
    }
    return { ok: true, canvas: res.canvas, ...res.results[0].result };
  }));

/* ---------- 连续调用（脚本化） ---------- */

const REF_RE = /\$\{\s*([A-Za-z_][\w-]*)(?:\.([\w.]+))?\s*\}/g;

/** 取步骤结果字段（点路径）；未定义步骤/字段直接报 BAD_REF */
function resolveRef(stepName, pathStr, resultsByName) {
  if (!resultsByName.has(stepName)) {
    throw fail('BAD_REF', `引用未定义步骤: ${stepName}`, `可用步骤名: ${[...resultsByName.keys()].join(', ') || '（无）'}`);
  }
  let cur = resultsByName.get(stepName);
  if (pathStr) {
    for (const key of pathStr.split('.')) {
      if (cur !== null && typeof cur === 'object' && key in cur) cur = cur[key];
      else { cur = undefined; break; }
    }
  }
  if (cur === undefined) {
    throw fail('BAD_REF', `引用字段不存在: ${stepName}.${pathStr}`, '检查前面步骤返回结果里是否有该字段');
  }
  return cur;
}

/** 递归替换 ${步骤名.字段路径}：整串单引用保留原类型，字符串内插转文本 */
function resolveRefs(value, resultsByName) {
  if (typeof value === 'string') {
    const whole = value.match(/^\$\{\s*([A-Za-z_][\w-]*)(?:\.([\w.]+))?\s*\}$/);
    if (whole) return resolveRef(whole[1], whole[2], resultsByName);
    return value.replace(REF_RE, (m, stepName, pathStr) => {
      const cur = resolveRef(stepName, pathStr, resultsByName);
      return typeof cur === 'string' ? cur : JSON.stringify(cur);
    });
  }
  if (Array.isArray(value)) return value.map((v) => resolveRefs(v, resultsByName));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolveRefs(v, resultsByName);
    return out;
  }
  return value;
}

tool('canvas_sequence',
  '按顺序执行多个画布工具调用（等价于写一次脚本），无需自己写脚本即可连续调用画图工具。'
  + '每步 {name?, tool, args}；支持 ${步骤名.字段路径} 引用前面步骤的返回结果（如 ${new1.canvas.id}），整串单引用保留原类型。'
  + '禁止递归调用 canvas_sequence；最多 50 步；遇错即停（stopOnError 默认 true）。'
  + 'canvas_render 返回的图片默认只保留最后 maxImages 张（默认 1）。',
  {
    calls: z.array(z.object({
      name: z.string().optional().describe('步骤名，供后续 ${name.field} 引用；默认 step1/step2…'),
      tool: z.string().describe('要调用的画布工具名（canvas_new/canvas_draw/canvas_render 等，不能是 canvas_sequence）'),
      args: z.record(z.unknown()).optional().describe('工具参数，可含 ${步骤名.字段} 引用'),
    })).min(1).max(50).describe('按顺序调用的步骤列表'),
    stopOnError: z.boolean().optional().describe('首个失败即停止，默认 true'),
    maxImages: z.number().int().min(0).max(8).optional().describe('最多保留多少张图片结果（取最后几张），默认 1'),
  },
  wrap(async ({ calls, stopOnError = true, maxImages = 1 }) => {
    const resultsByName = new Map();
    const results = [];
    const images = [];
    let failed = -1;
    const avail = [...TOOL_IMPL.keys()].filter((n) => n !== 'canvas_sequence').join(', ');
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i] || {};
      const name = call.name || `step${i + 1}`;
      const toolName = call.tool;
      if (toolName === 'canvas_sequence') {
        const e = fail('RECURSION_FORBIDDEN', `第 ${i + 1} 步(${name}/${toolName})失败: canvas_sequence 不能调用自身`, '把步骤展开为平铺调用数组，不要再嵌套 canvas_sequence');
        e.details = { failed: i, results };
        throw e;
      }
      const entry = TOOL_IMPL.get(toolName);
      if (!entry) {
        const e = fail('UNKNOWN_TOOL', `第 ${i + 1} 步(${name}/${toolName})失败: 未知工具`, `可用工具: ${avail}`);
        e.details = { failed: i, results };
        throw e;
      }
      let data;
      try {
        const resolved = resolveRefs(call.args || {}, resultsByName);
        const args = z.object(entry.schema).parse(resolved);
        const out = await entry.impl(args);
        if (out && Array.isArray(out.content)) {
          for (const b of out.content) {
            if (b.type === 'image') images.push(b);
            else if (b.type === 'text') {
              try { data = JSON.parse(b.text); } catch { data = b.text; }
            }
          }
        } else {
          data = out;
        }
      } catch (err) {
        // 区分 zod 参数校验失败（INVALID_ARGS）与工具运行期失败（OP_ERROR），
        // 否则普通 Error（如渲染失败）会被误归为参数错误且 hint 指向 args 字段。
        const isZod = !!(err && (err.name === 'ZodError' || Array.isArray(err.issues)));
        const code = err.code || (isZod ? 'INVALID_ARGS' : 'OP_ERROR');
        const hint = err.hint || (isZod ? '检查 args 字段类型与必填项' : undefined);
        if (stopOnError) {
          const e = fail(code, `第 ${i + 1} 步(${name}/${toolName})失败: ${err.message}`, hint);
          e.details = { failed: i, results };
          throw e;
        }
        results.push({ name, tool: toolName, ok: false, error: { code, message: String(err.message || err), ...(hint ? { hint } : {}) } });
        failed = i;
        continue;
      }
      resultsByName.set(name, data);
      results.push({ name, tool: toolName, ok: true, result: data });
    }
    if (failed >= 0) {
      const bad = results[failed];
      const e = fail(bad.error.code, `第 ${failed + 1} 步(${bad.name}/${bad.tool})失败: ${bad.error.message}`, bad.error.hint);
      e.details = { failed, results };
      throw e;
    }
    const kept = maxImages > 0 ? images.slice(-maxImages) : [];
    return {
      content: [
        { type: 'text', text: JSON.stringify({ ok: true, count: results.length, results }) },
        ...kept,
      ],
    };
  }));

/* ---------- 启动 ---------- */

process.stderr.write(`[a4-sketch] MCP stdio 服务就绪 v${PKG.version}，画布工作区: ${mgr.home}\n`);
await server.connect(new StdioServerTransport());

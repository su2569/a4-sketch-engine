#!/usr/bin/env node
// cli.js — a4-sketch 命令行工具
// 机器可读约定：stdout 永远输出单个 JSON；退出码 0=成功、1=业务错误、2=用法错误。
//
// 用法：
//   a4-sketch new  [--paper A4|--width W --height H] [--dpi N] [--alias X] [--background C] [--landscape]
//   a4-sketch list
//   a4-sketch query --canvas <编号|别名>
//   a4-sketch render --canvas <编号|别名> [--out 相对路径] [--antialias fxaa|ssaa|ssaa+fxaa] [--ssaa-factor 2]
//   a4-sketch run   <batch.json> [--canvas <编号|别名>] [--continue]
//   a4-sketch run   --stdin     [--canvas <编号|别名>]
//   a4-sketch vectorize <源图> --canvas <编号|别名> [--colors 512] [--median 0] [--min-area 1]
//                                   [--quant-cycles 4] [--stroke-min 6]
//                                   [--stroke-width 0] [--stroke-under] [--gap-fill blur|dominant|white] [--underlay-div 2]
//                                   [--fit resize|none] [--layer ink] [--no-replace] [--force] [--render] [--out 路径]
//   a4-sketch svg <源svg> --canvas <编号|别名> [--fit resize|none] [--width W] [--height H] [--scale S]
//                                   [--offset-x X] [--offset-y Y] [--precision 2] [--layer ink|top] [--replace]
//                                   [--id-prefix svg] [--render] [--out 路径]
//   a4-sketch edit --canvas <编号|别名> (--edits JSON | --edits-file edits.json) [--layer ink|top] [--render] [--out 路径]
//   a4-sketch alias --canvas <编号|别名> --name <别名|->   （"-" 表示清除别名）
//   a4-sketch delete --canvas <编号|别名>
//   a4-sketch help
// 通用：--home <目录> 覆盖画布工作区（默认 ./canvases，或环境变量 A4_SKETCH_HOME）
// batch.json 格式：{"canvas":"cv_xxx","ops":[{...}]} 或直接一个操作数组

import fs from 'fs';
import pathModule from 'path';
import { fileURLToPath } from 'url';
import { CanvasManager } from './canvas-manager.js';
import { OP_LIST } from './dsl.js';

const USAGE = `a4-sketch — AI 画板引擎命令行（vBETA）
命令:
  new                                        新建画布，返回编号
  list                                       列出全部画布
  query    --canvas <编号|别名>              画布全量状态（编号/形状/信息）
  render   --canvas <编号|别名> [--out 路径]  渲染 PNG（默认 out/render.png）
           [--antialias none|fxaa|ssaa|ssaa+fxaa] [--ssaa-factor 2]
           [--scale 2 | --dpi 600] [--tile-height 1024] [--renderer cpu|gpu] [--no-fallback]
  run      <batch.json> | --stdin            执行一批 DSL 操作
  vectorize <源图> --canvas <编号|别名>       把位图整体矢量化为上万个 shape（自动适配画布尺寸）
           [--colors 512] [--median 0] [--min-area 1] [--quant-cycles 4] [--stroke-min 6]
           [--stroke-width 0] [--stroke-under] [--gap-fill blur|dominant|white] [--underlay-div 2]
           [--fit resize|none] [--layer ink] [--no-replace]
           [--render] [--out 路径] [--antialias ssaa] [--ssaa-factor 2]
  svg      <源svg> --canvas <编号|别名>       导入 SVG 文件或 --svg 字符串为可编辑形状
           [--fit resize|none] [--width W] [--height H] [--scale S]
           [--offset-x X] [--offset-y Y] [--precision 2] [--layer ink|top]
           [--replace] [--id-prefix svg] [--render] [--out 路径]
  edit     --canvas <编号|别名>               按索引编辑形状：--edits JSON 或 --edits-file 文件
           [--layer ink|top] [--render] [--out 路径]
  alias    --canvas <编号|别名> --name X      设置别名（- 表示清除）
  delete   --canvas <编号|别名>              删除画布（不可恢复）
  help                                       本帮助
通用选项:
  --home <目录>   画布工作区（默认 ./canvases，或 A4_SKETCH_HOME）
  run 批处理格式: {"canvas":"cv_xxx","ops":[{"op":"addStroke",...},...]}
  可用 op: ${OP_LIST.join(', ')}`;

/** 极简参数解析：--key value / --key（布尔）。负数视为值。 */
function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const key = t.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[key] = next; i++; } else { flags[key] = true; }
    } else pos.push(t);
  }
  return { pos, flags };
}

const out = (obj) => console.log(JSON.stringify(obj, null, 2));
const die = (err, exitCode = 1) => {
  out({ ok: false, error: { code: err.code || 'OP_ERROR', message: String(err.message || err), ...(err.hint ? { hint: err.hint } : {}) } });
  process.exit(exitCode);
};

function needCanvas(flags) {
  if (!flags.canvas || flags.canvas === true) {
    const e = new Error('缺少 --canvas <编号|别名>');
    e.code = 'INVALID_ARGS';
    e.hint = '用 a4-sketch list 查看全部画布编号';
    die(e, 2);
  }
  return String(flags.canvas);
}

async function main() {
  const { pos, flags } = parseArgs(process.argv.slice(2));
  const cmd = pos[0] || 'help';
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') { console.log(USAGE); return; }
  const mgr = new CanvasManager(flags.home);
  const num = (v) => (v === undefined || v === true ? undefined : Number(v));

  switch (cmd) {
    case 'new': {
      const cfg = {};
      if (flags.alias) cfg.alias = String(flags.alias);
      if (flags.paper) cfg.paper = String(flags.paper);
      if (flags.dpi !== undefined) cfg.dpi = num(flags.dpi);
      if (flags.width !== undefined) cfg.width = num(flags.width);
      if (flags.height !== undefined) cfg.height = num(flags.height);
      if (flags.unit) cfg.unit = String(flags.unit);
      if (flags.background) cfg.background = String(flags.background);
      if (flags.landscape) cfg.landscape = true;
      const record = mgr.create(cfg);
      out({ ok: true, canvas: record });
      return;
    }
    case 'list': {
      const canvases = mgr.list();
      out({ ok: true, count: canvases.length, canvases });
      return;
    }
    case 'query': {
      out({ ok: true, ...mgr.query(needCanvas(flags)) });
      return;
    }
    case 'render': {
      const r = await mgr.render(needCanvas(flags), {
        out: flags.out === true ? undefined : flags.out,
        antialias: flags.antialias === true ? undefined : flags.antialias,
        ssaaFactor: num(flags['ssaa-factor'] ?? flags.ssaaFactor),
        scale: num(flags.scale),
        dpi: num(flags.dpi),
        tileHeight: num(flags['tile-height']),
        renderer: flags.renderer === true ? undefined : flags.renderer,
        fallback: flags['no-fallback'] === true ? false : undefined,
      });
      out({ ok: true, ...r });
      return;
    }
    case 'vectorize': {
      const src = pos[1];
      if (!src) {
        die({ code: 'INVALID_ARGS', message: 'vectorize 需要源图路径', hint: 'a4-sketch vectorize <源图> --canvas <编号|别名>' }, 2);
      }
      const ops = [{
        op: 'vectorizeImage',
        path: pathModule.resolve(src),
        colors: num(flags.colors),
        median: num(flags.median),
        minArea: num(flags['min-area'] !== undefined ? flags['min-area'] : flags.minArea),
        quantCycles: num(flags['quant-cycles']),
        strokeMin: num(flags['stroke-min']),
        strokeWidth: num(flags['stroke-width'] !== undefined ? flags['stroke-width'] : flags.strokeWidth),
        strokeUnder: flags['stroke-under'] === true,
        gapFill: flags['gap-fill'] !== undefined ? String(flags['gap-fill']) : undefined,
        underlayDiv: num(flags['underlay-div']),
        fit: flags.fit !== undefined ? String(flags.fit) : undefined,
        layer: flags.layer !== undefined ? String(flags.layer) : undefined,
        replace: flags['no-replace'] === true ? false : undefined,
        force: flags.force === true,
        cache: flags.nocache === true ? false : undefined,
      }];
      // 允许一次调用顺带渲染
      if (flags.render === true || flags.out !== undefined) {
        ops.push({
          op: 'renderPNG',
          out: flags.out === true ? 'out/vectorize.png' : flags.out,
          antialias: flags.antialias === true ? undefined : flags.antialias,
          ssaaFactor: num(flags['ssaa-factor']),
          scale: num(flags.scale),
          dpi: num(flags.dpi),
          tileHeight: num(flags['tile-height']),
          renderer: flags.renderer === true ? undefined : flags.renderer,
          fallback: flags['no-fallback'] === true ? false : undefined,
        });
      }
      const res = await mgr.exec(needCanvas(flags), ops, { log: (m) => process.stderr.write(m + '\n') });
      out({ ok: res.ok, canvas: res.canvas, ...(res.failed !== undefined ? { failed: res.failed } : {}), results: res.results });
      process.exitCode = res.ok ? 0 : 1;
      return;
    }
    case 'svg': {
      const src = pos[1] || (flags.svg !== undefined && flags.svg !== true ? String(flags.svg) : undefined);
      if (!src) {
        die({ code: 'INVALID_ARGS', message: 'svg 需要 SVG 文件路径或 --svg 字符串', hint: 'a4-sketch svg <x.svg> --canvas <编号|别名> [--fit resize|none] [--replace]' }, 2);
      }
      const isString = src.trim().startsWith('<');
      if (!isString && !fs.existsSync(src)) {
        die({ code: 'SVG_NOT_FOUND', message: `SVG 文件不存在: ${src}`, hint: '确认路径正确，或直接传 --svg "<svg ...>…</svg>" 字符串' }, 1);
      }
      const offset = flags['offset-x'] !== undefined || flags['offset-y'] !== undefined
        ? { x: num(flags['offset-x']) ?? 0, y: num(flags['offset-y']) ?? 0 }
        : undefined;
      const ops = [{
        op: 'addSVG',
        ...(isString ? { svg: src } : { path: pathModule.resolve(src) }),
        fit: flags.fit !== undefined ? String(flags.fit) : undefined,
        width: num(flags.width),
        height: num(flags.height),
        scale: num(flags.scale),
        offset,
        precision: num(flags.precision),
        layer: flags.layer !== undefined ? String(flags.layer) : undefined,
        replace: flags.replace === true,
        idPrefix: flags['id-prefix'] !== undefined ? String(flags['id-prefix']) : undefined,
      }];
      if (flags.render === true || flags.out !== undefined) {
        ops.push({
          op: 'renderPNG',
          out: flags.out === true ? 'out/svg.png' : flags.out,
          antialias: flags.antialias === true ? undefined : flags.antialias,
          ssaaFactor: num(flags['ssaa-factor']),
          scale: num(flags.scale),
          dpi: num(flags.dpi),
          tileHeight: num(flags['tile-height']),
          renderer: flags.renderer === true ? undefined : flags.renderer,
          fallback: flags['no-fallback'] === true ? false : undefined,
        });
      }
      const res = await mgr.exec(needCanvas(flags), ops);
      out({ ok: res.ok, canvas: res.canvas, ...(res.failed !== undefined ? { failed: res.failed } : {}), results: res.results });
      process.exitCode = res.ok ? 0 : 1;
      return;
    }
    case 'edit': {
      let raw;
      if (flags.edits !== undefined && flags.edits !== true) raw = String(flags.edits);
      else if (flags['edits-file'] !== undefined && flags['edits-file'] !== true) raw = fs.readFileSync(pathModule.resolve(String(flags['edits-file'])), 'utf8');
      else die({ code: 'INVALID_ARGS', message: 'edit 需要 --edits JSON 或 --edits-file 文件', hint: '示例: a4-sketch edit --canvas X --edits \'[{"index":0,"remove":1}]\'' }, 2);
      let edits;
      try { edits = JSON.parse(raw); } catch (err) {
        die({ code: 'INVALID_ARGS', message: `edits 不是合法 JSON: ${err.message}`, hint: '传入 JSON 数组（文件建议用 --edits-file 避免命令行转义）' }, 2);
      }
      const ops = [{ op: 'editShapes', edits, layer: flags.layer !== undefined ? String(flags.layer) : undefined }];
      if (flags.render === true || flags.out !== undefined) {
        ops.push({
          op: 'renderPNG',
          out: flags.out === true ? 'out/edit.png' : flags.out,
          antialias: flags.antialias === true ? undefined : flags.antialias,
          ssaaFactor: num(flags['ssaa-factor']),
          scale: num(flags.scale),
          dpi: num(flags.dpi),
          tileHeight: num(flags['tile-height']),
          renderer: flags.renderer === true ? undefined : flags.renderer,
          fallback: flags['no-fallback'] === true ? false : undefined,
        });
      }
      const res = await mgr.exec(needCanvas(flags), ops);
      out({ ok: res.ok, canvas: res.canvas, ...(res.failed !== undefined ? { failed: res.failed } : {}), results: res.results });
      process.exitCode = res.ok ? 0 : 1;
      return;
    }
    case 'alias': {
      const name = flags.name === true || flags.name === undefined ? undefined : String(flags.name);
      if (name === undefined) die({ code: 'INVALID_ARGS', message: '缺少 --name <别名|->', hint: '"-" 表示清除别名' }, 2);
      const record = name === '-' ? mgr.clearAlias(needCanvas(flags)) : mgr.setAlias(needCanvas(flags), name);
      out({ ok: true, canvas: record });
      return;
    }
    case 'delete': {
      out({ ok: true, ...mgr.remove(needCanvas(flags)) });
      return;
    }
    case 'run': {
      let batch;
      if (flags.stdin) batch = JSON.parse(fs.readFileSync(0, 'utf8'));
      else if (pos[1]) batch = JSON.parse(fs.readFileSync(pathModule.resolve(pos[1]), 'utf8'));
      else die({ code: 'INVALID_ARGS', message: 'run 需要 batch.json 路径或 --stdin', hint: '批处理格式: {"canvas":"cv_xxx","ops":[...]} 或直接一个操作数组' }, 2);
      const ops = Array.isArray(batch) ? batch : batch.ops;
      const canvas = (flags.canvas && flags.canvas !== true ? String(flags.canvas) : null) || (batch && batch.canvas) || null;
      if (!canvas) die({ code: 'E_NO_CANVAS', message: '批处理未指定画布', hint: '在 batch 顶层加 "canvas" 字段，或命令行加 --canvas <编号|别名>' }, 2);
      const res = await mgr.exec(canvas, ops, { continueOnError: flags.continue === true });
      out({ ok: res.ok, canvas: res.canvas, ...(res.failed !== undefined ? { failed: res.failed } : {}), results: res.results });
      process.exitCode = res.ok ? 0 : 1;
      return;
    }
    default:
      die({ code: 'UNKNOWN_COMMAND', message: `未知命令: ${cmd}`, hint: '运行 a4-sketch help 查看用法' }, 2);
  }
}

main().catch((e) => die(e, 1));

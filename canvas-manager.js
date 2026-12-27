// canvas-manager.js — 画布注册表与编号体系
// 每个画布拥有唯一编号（cv_ + 8位hex）和可选别名，独立目录持久化：
//   <home>/index.json            注册表：编号 → 元信息（别名/尺寸/时间）
//   <home>/<编号>/doc.json       引擎 toJSON 快照（loadJSON 可回放）
//   <home>/<编号>/out/*.png      渲染产物
// home 目录解析顺序：构造参数 > 环境变量 A4_SKETCH_HOME > ./canvases
// 所有写盘均为「临时文件 + rename」原子替换，进程中断不会留下半截文件。

import crypto from 'crypto';
import fs from 'fs';
import pathModule from 'path';
import { SketchEngine } from './sketch-engine.js';
import { executeOps, fail } from './dsl.js';

const REGISTRY_VERSION = 1;

/** 原子写 JSON：同目录 .tmp 文件写完再 rename，避免半截文件 */
function writeJsonAtomic(file, obj) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

export class CanvasManager {
  /**
   * @param {string} [home] 画布工作区根目录（默认 ./canvases 或 A4_SKETCH_HOME）
   */
  constructor(home) {
    this.home = pathModule.resolve(
      home || process.env.A4_SKETCH_HOME || pathModule.join(process.cwd(), 'canvases'),
    );
    this._index = null;        // 注册表内容（每次从磁盘读取，保证跨进程一致）
    this._cache = new Map();   // 编号 → { engine, record, docStamp }（进程内热缓存）
    this._ensureHome();
  }

  _ensureHome() {
    fs.mkdirSync(this.home, { recursive: true });
    const f = this._indexPath();
    if (!fs.existsSync(f)) {
      writeJsonAtomic(f, { version: REGISTRY_VERSION, canvases: {} });
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || typeof parsed.canvases !== 'object') throw new Error('bad');
    } catch {
      throw fail('REGISTRY_CORRUPT', `画布注册表损坏: ${f}`, '备份后删除该文件可重建（画布目录内容仍在，但编号映射丢失）');
    }
  }

  _indexPath() { return pathModule.join(this.home, 'index.json'); }
  _canvasDir(id) { return pathModule.join(this.home, id); }

  /**
   * 读取注册表。CLI 子进程与 MCP 长驻进程会同时改 index.json，
   * 缓存 mtime 在「同一毫秒内连续写入」时会漏判（实测 npm test 复现过画布丢失），
   * 故注册表不缓存、每次从磁盘读。文件仅 KB 级、操作不频繁，开销可忽略。
   */
  _readIndex() {
    this._index = JSON.parse(fs.readFileSync(this._indexPath(), 'utf8'));
    return this._index;
  }

  /** 写注册表：原子替换（临时文件 + rename） */
  _writeIndex() { writeJsonAtomic(this._indexPath(), this._index); }

  _newId() {
    const index = this._readIndex();
    do {
      var id = `cv_${crypto.randomBytes(4).toString('hex')}`;
    } while (index.canvases[id]);
    return id;
  }

  /**
   * 新建画布。cfg 透传 SketchEngine 构造参数（paper/dpi/width/height/unit/landscape/background/mode...），
   * 额外支持 alias 别名（全局唯一，可省略）。
   * @returns {{id, alias, widthPx, heightPx, dpi, paper, background, created, updated}}
   */
  create(cfg = {}) {
    const { alias = null, ...engineCfg } = cfg;
    const index = this._readIndex();
    if (alias != null) {
      if (typeof alias !== 'string' || !alias.trim()) {
        throw fail('INVALID_ARGS', '别名必须是非空字符串', '省略 alias 参数可自动不设别名');
      }
      if (Object.values(index.canvases).some((c) => c.alias === alias)) {
        throw fail('ALIAS_TAKEN', `别名已被使用: ${alias}`, '换一个别名，或省略 alias 直接用编号');
      }
    }
    const engine = new SketchEngine(Object.keys(engineCfg).length ? engineCfg : 300);
    const id = this._newId();
    const now = new Date().toISOString();
    const info = engine.canvasInfo();
    const record = {
      id, alias,
      widthPx: info.widthPx, heightPx: info.heightPx, dpi: info.dpi,
      paper: info.paper || null, background: info.background,
      created: now, updated: now,
    };
    index.canvases[id] = record;
    this._writeIndex();
    fs.mkdirSync(pathModule.join(this._canvasDir(id), 'out'), { recursive: true });
    this._cache.set(id, { engine, record });
    this._saveDoc(id);
    return { ...record };
  }

  /** 编号或别名 → 记录。未知时抛 UNKNOWN_CANVAS 并列出全部可用画布 */
  resolve(idOrAlias) {
    const index = this._readIndex();
    if (index.canvases[idOrAlias]) return { ...index.canvases[idOrAlias] };
    const byAlias = Object.values(index.canvases).filter((c) => c.alias === idOrAlias);
    if (byAlias.length === 1) return { ...byAlias[0] };
    if (byAlias.length > 1) {
      throw fail('AMBIGUOUS_ALIAS', `别名对应多个画布: ${idOrAlias}`, `请改用编号: ${byAlias.map((c) => c.id).join(', ')}`);
    }
    const all = Object.values(index.canvases)
      .map((c) => `${c.id}${c.alias ? `(${c.alias})` : ''}`)
      .join(', ');
    throw fail('UNKNOWN_CANVAS', `画布不存在: ${idOrAlias}`, `可用画布: ${all || '（还没有画布，先用 canvas_new 创建）'}`);
  }

  /** doc.json 的变更指纹 = mtime + size（单一 mtime 在毫秒级连续写入时会漏判） */
  _docStamp(id) {
    try {
      const st = fs.statSync(pathModule.join(this._canvasDir(id), 'doc.json'));
      return `${st.mtimeMs}:${st.size}`;
    } catch { return '-1'; }
  }

  /**
   * 打开（含惰性加载 doc.json）并返回 { engine, record }。
   * 若另一个进程已改动该画布的 doc.json，按 mtime+size 指纹检测并重新加载，
   * 避免进程内陈旧 engine 覆盖掉外部改动。
   */
  get(idOrAlias) {
    const record = this.resolve(idOrAlias);
    const docStamp = this._docStamp(record.id);
    let entry = this._cache.get(record.id);
    if (!entry) {
      const engine = new SketchEngine(record.dpi || 300);
      engine.loadJSON(fs.readFileSync(pathModule.join(this._canvasDir(record.id), 'doc.json'), 'utf8'));
      entry = { engine, record, docStamp };
      this._cache.set(record.id, entry);
    } else if (docStamp !== entry.docStamp) {
      entry.engine.loadJSON(fs.readFileSync(pathModule.join(this._canvasDir(record.id), 'doc.json'), 'utf8'));
      entry.docStamp = docStamp;
    }
    entry.record = record;
    return entry;
  }

  /** 持久化画布文档，并同步注册表中的尺寸等元信息 */
  _saveDoc(id) {
    const entry = this._cache.get(id);
    if (!entry) return;
    const info = entry.engine.canvasInfo();
    Object.assign(entry.record, {
      widthPx: info.widthPx, heightPx: info.heightPx, dpi: info.dpi,
      paper: info.paper || entry.record.paper, background: info.background,
      updated: new Date().toISOString(),
    });
    this._readIndex().canvases[id] = entry.record;
    this._writeIndex();
    writeJsonAtomic(pathModule.join(this._canvasDir(id), 'doc.json'), entry.engine.doc);
    entry.docStamp = this._docStamp(id); // 同步：本进程刚写入，勿在下次 get 时误判为外部改动
  }

  /** 画布列表（按创建时间升序） */
  list() {
    return Object.values(this._readIndex().canvases)
      .sort((a, b) => (a.created < b.created ? -1 : 1))
      .map((c) => ({ ...c }));
  }

  /** 解析落盘路径：相对路径基于画布目录；绝对路径必须落在工作区内 */
  resolveOut(idOrAlias, out, def = 'out/render.png') {
    const record = this.resolve(idOrAlias);
    const dir = this._canvasDir(record.id);
    const p = pathModule.resolve(dir, out || def);
    if (p !== this.home && !p.startsWith(this.home + pathModule.sep)) {
      throw fail('PATH_FORBIDDEN', `导出路径越出画布工作区: ${p}`, `相对路径基于画布目录 ${dir} 解析；绝对路径必须位于工作区 ${this.home} 内`);
    }
    fs.mkdirSync(pathModule.dirname(p), { recursive: true });
    return p;
  }

  /**
   * 在指定画布上执行一批 DSL 操作，结束后自动持久化。
   * @returns {{ok, results, failed?}} 详见 dsl.js executeOps
   */
  async exec(idOrAlias, ops, opts = {}) {
    const { engine, record } = this.get(idOrAlias);
    const ctx = {
      resolveOut: (out, def) => this.resolveOut(record.id, out, def),
      // 矢量化缓存落在画布目录下，与画布同生命周期（删除画布即清缓存）
      cacheDir: pathModule.join(this._canvasDir(record.id), '.vec'),
      log: opts.log,
      // 透传 CLI run --continue：某个 op 失败后继续执行后续 op
      continueOnError: opts.continueOnError === true,
    };
    const res = await executeOps(engine, ops, ctx);
    this._saveDoc(record.id);
    return { ...res, canvas: record.id };
  }

  /** 渲染 PNG（默认 out/render.png，可被 opts.out 覆盖；透传 scale/dpi/tileHeight/renderer 等） */
  async render(idOrAlias, opts = {}) {
    const { engine, record } = this.get(idOrAlias);
    const p = this.resolveOut(record.id, opts.out, 'out/render.png');
    await engine.renderPNG(p, {
      antialias: opts.antialias, ssaaFactor: opts.ssaaFactor,
      scale: opts.scale, dpi: opts.dpi, tileHeight: opts.tileHeight,
      renderer: opts.renderer, fallback: opts.fallback,
    });
    return { canvas: record.id, path: p };
  }

  /** 画布全量状态：元信息 + 编号清单 + 形状清单（AI 巡检用） */
  query(idOrAlias) {
    const { engine, record } = this.get(idOrAlias);
    return {
      canvas: record,
      info: engine.canvasInfo(),
      ids: engine.listIds(),
      shapes: engine.listShapes(),
    };
  }

  /** 删除画布：目录与注册表一并移除（不可恢复） */
  remove(idOrAlias) {
    const record = this.resolve(idOrAlias);
    fs.rmSync(this._canvasDir(record.id), { recursive: true, force: true });
    delete this._readIndex().canvases[record.id];
    this._writeIndex();
    this._cache.delete(record.id);
    return { removed: record.id, alias: record.alias };
  }

  /** 设置 / 更换别名 */
  setAlias(idOrAlias, alias) {
    const record = this.resolve(idOrAlias);
    if (typeof alias !== 'string' || !alias.trim()) {
      throw fail('INVALID_ARGS', '别名必须是非空字符串', '传 null 或空串表示清除别名，可用 clearAlias');
    }
    const index = this._readIndex();
    if (Object.values(index.canvases).some((c) => c.alias === alias && c.id !== record.id)) {
      throw fail('ALIAS_TAKEN', `别名已被使用: ${alias}`, '换一个别名');
    }
    record.alias = alias;
    record.updated = new Date().toISOString();
    index.canvases[record.id] = record;
    this._writeIndex();
    const entry = this._cache.get(record.id);
    if (entry) entry.record = record;
    return { ...record };
  }

  /** 清除别名 */
  clearAlias(idOrAlias) {
    const record = this.resolve(idOrAlias);
    record.alias = null;
    record.updated = new Date().toISOString();
    this._readIndex().canvases[record.id] = record;
    this._writeIndex();
    const entry = this._cache.get(record.id);
    if (entry) entry.record = record;
    return { ...record };
  }
}

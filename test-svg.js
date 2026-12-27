// test-svg.js — SVG 导入（addSVG）与形状按索引编辑（editShapes / pen_edit 风格）验证
import fs from 'fs';
import pathModule from 'path';
import { execFileSync } from 'child_process';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';
import { executeOps } from './dsl.js';
import { CanvasManager } from './canvas-manager.js';

let pass = 0, fail = 0;
const ok = (n, c, e = '') => { c ? (pass++, console.log(`  ✓ ${n}`)) : (fail++, console.log(`  ✗ ${n} ${e}`)); };
const throws = (fn) => { try { fn(); return null; } catch (err) { return err; } };

fs.mkdirSync('out', { recursive: true });

async function pixels(file, W, H) {
  const img = await loadImage(fs.readFileSync(file));
  const c = createCanvas(W, H); const x = c.getContext('2d'); x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, W, H).data;
}
const px = (d, W, x, y) => { const i = (y * W + x) * 4; return { r: d[i], g: d[i + 1], b: d[i + 2], a: d[i + 3] }; };
const svgRect = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100">
  <rect x="10" y="10" width="80" height="60" fill="#ff0000"/>
  <circle cx="150" cy="50" r="30" fill="#00ff00" stroke="#000" stroke-width="2"/>
</svg>`;

/* ============ 1. SVG 字符串导入 ============ */
console.log('\n[1] addSVG 字符串导入 + 画布自适应尺寸');
{
  const e = new SketchEngine({ width: 50, height: 50, background: '#ffffff' });
  const r = e.addSVG(svgRect);
  ok('返回形状数与尺寸', r.shapes === 2 && r.width === 200 && r.height === 100, JSON.stringify(r));
  ok('画布自动 resize 到 SVG 尺寸', e.width === 200 && e.height === 100);
  const ls = e.listShapes();
  ok('listShapes 含 index/z/fillColor', ls.length === 2 && ls[0].index === 0 && ls[0].fillColor === '#ff0000' && ls[1].stroke === true, JSON.stringify(ls));
  ok('id 使用 idPrefix 序号', r.ids[0] === 'svg:1' && r.ids[1] === 'svg:2', JSON.stringify(r.ids));

  await e.renderPNG('out/_svg-1.png');
  const d = await pixels('out/_svg-1.png', 200, 100);
  ok('矩形红填充到位', px(d, 200, 20, 20).r > 200 && px(d, 200, 20, 20).g < 60, JSON.stringify(px(d, 200, 20, 20)));
  ok('圆形绿填充到位', px(d, 200, 150, 50).g > 200 && px(d, 200, 150, 50).r < 60, JSON.stringify(px(d, 200, 150, 50)));
  ok('空白处保持白底', px(d, 200, 180, 90).r > 240 && px(d, 200, 180, 90).g > 240);
}

/* ============ 2. fit:none 映射 ============ */
console.log('\n[2] addSVG fit:none 保持画布尺寸 + scale/offset 映射');
{
  const e = new SketchEngine({ width: 300, height: 200, background: '#ffffff' });
  const r = e.addSVG('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect x="0" y="0" width="100" height="50" fill="#0000ff"/></svg>',
    { fit: 'none', scale: 2, offset: { x: 10, y: 20 } });
  ok('画布尺寸不变', e.width === 300 && e.height === 200 && r.width === 300 && r.height === 200);
  await e.renderPNG('out/_svg-2.png');
  const d = await pixels('out/_svg-2.png', 300, 200);
  ok('缩放偏移后蓝色落在 (10,20)-(210,120)', px(d, 300, 100, 70).b > 200 && px(d, 300, 15, 25).b > 200, JSON.stringify(px(d, 300, 100, 70)));
  ok('映射区域外保持白底', px(d, 300, 5, 10).r > 240 && px(d, 300, 250, 180).r > 240);
}

/* ============ 3. 文件路径导入与错误 ============ */
console.log('\n[3] addSVG 文件路径 / 不存在报错 / 不支持元素告警');
{
  const svgFile = pathModule.resolve('out/_svg-src.svg');
  fs.writeFileSync(svgFile, svgRect, 'utf8');
  const e = new SketchEngine({ width: 100, height: 100 });
  const r = e.addSVG(svgFile);
  ok('从文件路径导入', r.shapes === 2 && e.width === 200);
  const err = throws(() => e.addSVG(pathModule.resolve('out/_nope_missing.svg')));
  ok('不存在文件抛 SVG_NOT_FOUND', err && err.code === 'SVG_NOT_FOUND', String(err && err.message));

  const e2 = new SketchEngine({ width: 100, height: 100 });
  const r2 = e2.addSVG('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><text x="10" y="20">hi</text><rect x="10" y="10" width="30" height="30" fill="#f00"/></svg>');
  ok('不支持元素给 warning 且其余仍导入', r2.shapes === 1 && r2.warnings.some((w) => /text/i.test(w)), JSON.stringify(r2.warnings));
  const r3 = e2.addSVG(svgRect, { idPrefix: 'b' });
  ok('重复导入 id 不冲突', r3.ids[0] === 'b:1' && e2.doc.shapes.length === 3, JSON.stringify(r3.ids));
  const r4 = e2.addSVG(svgRect, { replace: true });
  ok('replace 清空旧形状', e2.doc.shapes.length === 2 && r4.shapes === 2);
}

/* ============ 4. 渐变（userSpaceOnUse 绝对坐标）与图层 ============ */
console.log('\n[4] SVG 渐变绝对坐标与 layer=top');
{
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
    <defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="200" y2="0">
      <stop offset="0" stop-color="#0000ff"/><stop offset="1" stop-color="#ff0000"/>
    </linearGradient></defs>
    <rect x="0" y="0" width="200" height="100" fill="url(#g)"/>
  </svg>`;
  const e = new SketchEngine({ width: 10, height: 10, background: '#ffffff' });
  const r = e.addSVG(svg);
  ok('渐变形状导入成功', r.shapes === 1);
  const f = e.doc.shapes[0].fill;
  ok('渐变对象带 absolute 标记', f && f.type === 'linear' && f.absolute === true && f.to.x === 200, JSON.stringify(f));
  await e.renderPNG('out/_svg-4.png');
  const d = await pixels('out/_svg-4.png', 200, 100);
  const left = px(d, 200, 10, 50), right = px(d, 200, 190, 50);
  ok('绝对坐标渐变：左蓝右红（未被包围盒二次映射）', left.b > left.r + 100 && right.r > right.b + 100,
    `左 ${JSON.stringify(left)} 右 ${JSON.stringify(right)}`);

  const eTop = new SketchEngine({ width: 200, height: 100, background: '#ffffff' });
  const rt = eTop.addSVG(svgRect, { layer: 'top' });
  ok('layer=top 归入 top 图层', rt.shapes === 2 && eTop.doc.shapes.every((s) => s.layer === 'top'));
}

/* ============ 5. undo 撤销整批导入 ============ */
console.log('\n[5] addSVG 整批入历史可一次 undo');
{
  const e = new SketchEngine({ width: 200, height: 100, background: '#ffffff' });
  e.addShape({ id: 'base', d: 'M0 0 L50 0 L50 50 L0 50 Z', fill: '#00f' });
  const before = e.history.length;
  e.addSVG(svgRect);
  ok('导入后形状数 = 原 1 + 新 2', e.doc.shapes.length === 3 && e.history.length === before + 1);
  e.undo();
  ok('一次 undo 撤销整批导入', e.doc.shapes.length === 1 && e.doc.shapes[0].id === 'base', JSON.stringify(e.listShapes()));
}

/* ============ 6. editShapes 基本操作 ============ */
console.log('\n[6] editShapes 删除 / 插入 / 替换 / 移动');
{
  const e = new SketchEngine({ width: 200, height: 100, background: '#ffffff' });
  e.addSVG(svgRect); // svg:1 红块, svg:2 绿圆
  e.addShape({ id: 'blue', d: 'M120 0 L200 0 L200 40 L120 40 Z', fill: '#0000ff' });

  const r = e.editShapes([
    { index: 2, remove: 1 },
    { index: 0, operations: [{ id: 'inserted', d: 'M0 0 L20 0 L20 20 L0 20 Z', fill: '#0000ff' }] },
    { from: 2, to: 0 },
  ]);
  ok('返回摘要', r.count === 3 && r.edits[0] === 'removed 1 at 2' && r.edits[1] === 'inserted 1 at 0' && r.edits[2] === 'moved 2 -> 0', JSON.stringify(r.edits));
  const ls = e.listShapes();
  ok('操作后层内 index 连续 0..n-1', ls.every((s, i) => s.index === i && s.z === i), JSON.stringify(ls));
  ok('移动后顺序为 svg:2, inserted, svg:1', ls[0].id === 'svg:2' && ls[1].id === 'inserted' && ls[2].id === 'svg:1', JSON.stringify(ls.map((s) => s.id)));
  ok('被删的 blue 不再存在', !e.doc.shapes.some((s) => s.id === 'blue'));

  const r2 = e.editShapes([{ index: 0, remove: 1, operations: [{ id: 'repl', d: 'M0 0 L10 0 L10 10 L0 10 Z', fill: '#00ff00' }] }]);
  ok('同一条里替换（删 1 插 1）', r2.count === 3 && e.doc.shapes.some((s) => s.id === 'repl') && !e.doc.shapes.some((s) => s.id === 'svg:2'), JSON.stringify(e.listShapes()));

  const e3 = new SketchEngine({ width: 100, height: 100, background: '#ffffff' });
  e3.addShape({ id: 'a', d: 'M0 0 L100 0 L100 100 L0 100 Z', fill: '#ff0000' });
  e3.addShape({ id: 'b', d: 'M0 0 L100 0 L100 100 L0 100 Z', fill: '#0000ff' });
  await e3.renderPNG('out/_svg-z0.png');
  const dz0 = await pixels('out/_svg-z0.png', 100, 100);
  ok('移动前 index1(蓝) 盖住 index0(红)', px(dz0, 100, 50, 50).b > 200);
  e3.editShapes([{ from: 1, to: 0 }]);
  await e3.renderPNG('out/_svg-z1.png');
  const dz1 = await pixels('out/_svg-z1.png', 100, 100);
  ok('把蓝移到 index0 后红(原 index0 变 index1)盖在上面', px(dz1, 100, 50, 50).r > 200, JSON.stringify(px(dz1, 100, 50, 50)));
}

/* ============ 7. editShapes 原子性与参数校验 ============ */
console.log('\n[7] editShapes 校验：任一失败整批不生效');
{
  const e = new SketchEngine({ width: 200, height: 100, background: '#ffffff' });
  e.addSVG(svgRect);
  const snap = JSON.stringify(e.doc);
  const hist = e.history.length;
  const cases = [
    ['edits 非数组', () => e.editShapes('x')],
    ['edits 为空', () => e.editShapes([])],
    ['未知字段', () => e.editShapes([{ index: 0, bogus: 1 }])],
    ['混用 index 与 from/to', () => e.editShapes([{ index: 0, from: 0, to: 1 }])],
    ['from/to 缺一个', () => e.editShapes([{ from: 0 }])],
    ['没有做任何改动', () => e.editShapes([{ index: 0 }])],
    ['index 越界', () => e.editShapes([{ index: 5, remove: 1 }])],
    ['index 非整数', () => e.editShapes([{ index: 0.5, remove: 1 }])],
    ['remove 过多', () => e.editShapes([{ index: 1, remove: 5 }])],
    ['第 2 条失败时第 1 条也不生效', () => e.editShapes([{ index: 0, remove: 1 }, { index: 9, remove: 1 }])],
  ];
  let allThrew = true;
  for (const [name, fn] of cases) {
    const err = throws(fn);
    if (!err) { allThrew = false; console.log(`    not thrown: ${name}`); }
  }
  ok('10 种非法输入全部抛错', allThrew);
  ok('失败后文档完全未变', JSON.stringify(e.doc) === snap);
  ok('失败后没压历史', e.history.length === hist, `${e.history.length} vs ${hist}`);

  const err = throws(() => e.editShapes([{ index: 0, remove: 1 }], { layer: 'weird' }));
  ok('未知 layer 回退为 ink 且正常执行', !err, String(err && err.message));
}

/* ============ 8. 图层隔离与插入 id 去重 ============ */
console.log('\n[8] layer 隔离 / 插入自动 id 去重');
{
  const e = new SketchEngine({ width: 200, height: 100, background: '#ffffff' });
  e.addSVG(svgRect);
  e.addSVG(svgRect, { layer: 'top', idPrefix: 't' });
  const r = e.editShapes([{ index: 0, remove: 1 }], { layer: 'top' });
  ok('编辑 top 层不影响 ink 层', r.count === 1 && e.doc.shapes.filter((s) => s.layer === 'ink').length === 2 && e.doc.shapes.filter((s) => s.layer === 'top').length === 1);
  ok('listShapes 按层顺序给出各自 index', JSON.stringify(e.listShapes().map((s) => [s.layer, s.index])) === JSON.stringify([['ink', 0], ['ink', 1], ['top', 0]]), JSON.stringify(e.listShapes()));

  const e2 = new SketchEngine({ width: 100, height: 100 });
  e2.addShape({ id: 'sh1', d: 'M0 0 L10 0 L10 10 Z', fill: '#f00' });
  e2.addShape({ id: 'sh2', d: 'M0 0 L20 0 L20 20 Z', fill: '#0f0' });
  const r2 = e2.editShapes([{ index: 0, operations: [{ d: 'M0 0 L30 0 L30 30 Z', fill: '#00f' }, { d: 'M0 0 L40 0 L40 40 Z', fill: '#0ff' }] }]);
  const ids = e2.doc.shapes.map((s) => s.id);
  ok('自动生成 id 不与已有冲突且唯一', new Set(ids).size === 4 && ids.filter((id) => /^sh\d+$/.test(id)).length === 4, JSON.stringify(ids));
  ok('插入 2 条摘要正确', r2.edits[0] === 'inserted 2 at 0' && r2.count === 4, JSON.stringify(r2.edits));

  const e3 = new SketchEngine({ width: 100, height: 100 });
  e3.addShape({ id: 'sh1', d: 'M0 0 L10 0 L10 10 Z', fill: '#f00' });
  const r3 = e3.editShapes([{ index: 0, operations: [{ id: 'custom', d: 'M0 0 L5 0 L5 5 Z', fill: '#00f' }] }]);
  ok('显式给 id 时沿用', r3.count === 2 && e3.doc.shapes[0].id === 'custom', JSON.stringify(e3.listShapes()));
}

/* ============ 9. addShape 增强（d-only / at 插入 / fillRule） ============ */
console.log('\n[9] addShape 支持纯 d 路径、at 指定插入位置、fillRule');
{
  const e = new SketchEngine({ width: 100, height: 100, background: '#ffffff' });
  const s1 = e.addShape({ id: 'a', d: 'M0 0 L100 0 L100 100 L0 100 Z', fill: '#ff0000' });
  ok('纯 d（无 points）可添加', s1.id === 'a' && e.doc.shapes.length === 1);
  const s2 = e.addShape({ id: 'b', d: 'M0 0 L100 0 L100 100 L0 100 Z', fill: '#0000ff', at: 0 });
  ok('at:0 插到最下并重编号 z', e.doc.shapes.find((s) => s.id === 'a').z === 1 && s2.z === 0 && e.listShapes()[0].id === 'b', JSON.stringify(e.listShapes()));

  const e2 = new SketchEngine({ width: 100, height: 100, background: '#ffffff' });
  e2.addShape({ id: 'ring', d: 'M10 10 L90 10 L90 90 L10 90 Z M30 30 L70 30 L70 70 L30 70 Z', fill: '#000000', fillRule: 'evenodd' });
  await e2.renderPNG('out/_svg-fr-eo.png');
  const de = await pixels('out/_svg-fr-eo.png', 100, 100);
  const e3 = new SketchEngine({ width: 100, height: 100, background: '#ffffff' });
  e3.addShape({ id: 'ring', d: 'M10 10 L90 10 L90 90 L10 90 Z M30 30 L70 30 L70 70 L30 70 Z', fill: '#000000', fillRule: 'nonzero' });
  await e3.renderPNG('out/_svg-fr-nz.png');
  const dn = await pixels('out/_svg-fr-nz.png', 100, 100);
  ok('evenodd 挖空中心、nonzero 填实中心', px(de, 100, 50, 50).r > 240 && px(dn, 100, 50, 50).r < 60,
    `eo=${px(de, 100, 50, 50).r} nz=${px(dn, 100, 50, 50).r}`);
}

/* ============ 10. DSL 接入 ============ */
console.log('\n[10] DSL addSVG / editShapes');
{
  const e = new SketchEngine({ width: 100, height: 100, background: '#ffffff' });
  const r1 = await executeOps(e, [{ op: 'addSVG', svg: svgRect }]);
  const rsv = r1.results[0].result;
  ok('DSL addSVG(svg 字符串) 成功', r1.ok && rsv.shapes === 2 && rsv.width === 200, JSON.stringify(rsv));
  const r2 = await executeOps(e, [{ op: 'editShapes', edits: [{ index: 0, remove: 1 }, { index: 0, operations: [{ d: 'M0 0 L40 0 L40 40 Z', fill: '#0000ff' }] }] }]);
  ok('DSL editShapes 成功返回 count/edits', r2.ok && r2.results[0].result.count === 2 && r2.results[0].result.edits.length === 2, JSON.stringify(r2.results[0]));
  const r3 = await executeOps(e, [{ op: 'editShapes', edits: [{ index: 99, remove: 1 }] }]);
  ok('DSL editShapes 非法编辑返回 ok:false + 错误', !r3.ok && r3.failed === 0 && r3.results[0].error.code === 'OP_ERROR', JSON.stringify(r3.results[0].error));
  const r4 = await executeOps(e, [{ op: 'editShapes' }]);
  ok('DSL editShapes 缺 edits 返回 INVALID_ARGS', !r4.ok && r4.results[0].error.code === 'INVALID_ARGS', JSON.stringify(r4.results[0].error));
  const r5 = await executeOps(e, [{ op: 'addSVG', path: 'out/_missing_svg.svg' }]);
  ok('DSL addSVG 文件不存在返回 SVG_NOT_FOUND', !r5.ok && r5.results[0].error.code === 'SVG_NOT_FOUND', JSON.stringify(r5.results[0].error));
  const r6 = await executeOps(e, [{ op: 'addSVG' }]);
  ok('DSL addSVG 缺参数返回 INVALID_ARGS', !r6.ok && r6.results[0].error.code === 'INVALID_ARGS');
  const r7 = await executeOps(e, [{ op: 'addShape', d: 'M0 0 L20 0 L20 20 Z', fill: '#0f0' }]);
  ok('DSL addShape 允许纯 d 路径', r7.ok && r7.results[0].result.id, JSON.stringify(r7.results[0].error || r7.results[0].result));
}

/* ============ 11. CLI svg / edit 子命令 ============ */
console.log('\n[11] CLI svg / edit 子命令');
{
  const HOME = pathModule.resolve('out/svg-cli-home');
  fs.rmSync(HOME, { recursive: true, force: true });
  const run = (args) => JSON.parse(execFileSync(process.execPath, ['cli.js', ...args, '--home', HOME], { encoding: 'utf8' }));
  const jNew = run(['new', '--width', '50', '--height', '50', '--dpi', '72', '--alias', 'SVG甲']);
  const cid = jNew.canvas.id;
  const svgFile = pathModule.resolve('out/_svg-cli.svg');
  fs.writeFileSync(svgFile, svgRect, 'utf8');
  const jSvg = run(['svg', svgFile, '--canvas', 'SVG甲', '--render', '--out', 'out/from-svg.png']);
  ok('CLI svg 导入 + 渲染成功', jSvg.ok === true && jSvg.results[0].result.shapes === 2 && fs.existsSync(jSvg.results[1].result.path),
    JSON.stringify(jSvg.results[0]));
  const jQuery = run(['query', '--canvas', cid]);
  ok('CLI query 反映导入后的画布尺寸与形状', jQuery.info.widthPx === 200 && jQuery.info.heightPx === 100 && jQuery.shapes.length === 2,
    JSON.stringify({ info: jQuery.info, shapes: jQuery.shapes.length }));

  const jEdit = run(['edit', '--canvas', cid, '--edits', JSON.stringify([{ index: 0, remove: 1 }])]);
  ok('CLI edit 删除成功', jEdit.ok === true && jEdit.results[0].result.count === 1, JSON.stringify(jEdit.results[0]));

  let exitStatus = 0, badOut = '';
  try {
    execFileSync(process.execPath, ['cli.js', 'edit', '--canvas', cid, '--edits', '[{"index":99,"remove":1}]', '--home', HOME], { encoding: 'utf8' });
  } catch (e) { exitStatus = e.status; badOut = e.stdout; }
  const badJson = JSON.parse(badOut);
  ok('CLI edit 非法索引退出码 1 且返回结构化错误', exitStatus === 1 && badJson.ok === false && badJson.results[0].error.code === 'OP_ERROR', badOut);
  let svgStatus = 0;
  try {
    execFileSync(process.execPath, ['cli.js', 'svg', pathModule.resolve('out/_not_exist.svg'), '--canvas', cid, '--home', HOME], { encoding: 'utf8' });
  } catch (e) { svgStatus = e.status; }
  ok('CLI svg 文件不存在退出码 1', svgStatus === 1, String(svgStatus));
}

/* ============ 12. 通过 CanvasManager 持久化回放 ============ */
console.log('\n[12] CanvasManager 持久化与回放');
{
  const HOME = pathModule.resolve('out/svg-mgr-home');
  fs.rmSync(HOME, { recursive: true, force: true });
  const mgr = new CanvasManager(HOME);
  const rec = mgr.create({ width: 100, height: 100, dpi: 72 });
  const res = await mgr.exec(rec.id, [
    { op: 'addSVG', svg: svgRect },
    { op: 'editShapes', edits: [{ index: 1, operations: [{ id: 'extra', d: 'M150 0 L200 0 L200 20 L150 20 Z', fill: '#0000ff' }] }] },
  ]);
  ok('mgr.exec addSVG + editShapes 成功', res.ok === true);
  const entry = mgr.get(rec.id);
  ok('内存引擎形状数 3 且 extra 在 index 1', entry.engine.doc.shapes.length === 3 && entry.engine.listShapes()[1].id === 'extra', JSON.stringify(entry.engine.listShapes()));
  const mgr2 = new CanvasManager(HOME);
  const entry2 = mgr2.get(rec.id);
  ok('新进程重载后形状与 z 一致', entry2.engine.doc.shapes.length === 3 && entry2.engine.width === 200
    && JSON.stringify(entry2.engine.listShapes().map((s) => [s.index, s.id])) === JSON.stringify([[0, 'svg:1'], [1, 'extra'], [2, 'svg:2']]),
    JSON.stringify(entry2.engine.listShapes()));
}

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;

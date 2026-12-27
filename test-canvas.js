// test-canvas.js — 画布编号注册表 / DSL 执行器 / CLI 断言
import fs from 'fs';
import pathModule from 'path';
import { execFileSync } from 'child_process';
import { CanvasManager } from './canvas-manager.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};
const throws = (fn) => { try { fn(); return null; } catch (e) { return e; } };

const HOME = pathModule.resolve('out/canvas-test-home');
fs.rmSync(HOME, { recursive: true, force: true });

/* --- C1 创建与编号 --- */
console.log('\n[C1] 画布创建与编号');
const mgr = new CanvasManager(HOME);
const rec = mgr.create({ alias: '草图甲', dpi: 72 });
ok('编号以 cv_ 开头 + 8 位 hex', /^cv_[0-9a-f]{8}$/.test(rec.id), rec.id);
ok('A4@72dpi → 595×842', rec.widthPx === 595 && rec.heightPx === 842, `${rec.widthPx}×${rec.heightPx}`);
ok('画布目录已建（doc.json + out/）', fs.existsSync(pathModule.join(HOME, rec.id, 'doc.json')) && fs.existsSync(pathModule.join(HOME, rec.id, 'out')));
const eDup = throws(() => mgr.create({ alias: '草图甲' }));
ok('别名重复 → ALIAS_TAKEN', eDup && eDup.code === 'ALIAS_TAKEN');
ok('注册表 index.json 已写入', fs.existsSync(pathModule.join(HOME, 'index.json')));

/* --- C2 编号/别名解析 --- */
console.log('\n[C2] 编号与别名解析');
ok('按编号解析', mgr.resolve(rec.id).id === rec.id);
ok('按别名解析', mgr.resolve('草图甲').id === rec.id);
const eUnk = throws(() => mgr.resolve('cv_ffffffff'));
ok('未知画布 → UNKNOWN_CANVAS + 可用清单', eUnk && eUnk.code === 'UNKNOWN_CANVAS' && eUnk.hint.includes('cv_'));
const eTrav = throws(() => mgr.resolve('../../etc'));
ok('路径穿越串不会命中画布', eTrav && eTrav.code === 'UNKNOWN_CANVAS');

/* --- C3 DSL 全流程（画线→分块→填色→渲染） --- */
console.log('\n[C3] DSL 全流程');
const res1 = await mgr.exec(rec.id, [
  { op: 'addStroke', points: [{ x: 50, y: 100 }, { x: 250, y: 180 }], width: 6 },
  { op: 'addStroke', points: [{ x: 50, y: 400 }, { x: 250, y: 500 }], width: 4 },
  { op: 'autoDetectBlocks', tolerance: 30 },
  { op: 'fillBlock', blockId: 'B1', color: '#ef4444', alpha: 0.5, mode: 'hull' },
  { op: 'renderPNG' },
]);
ok('五步全部成功', res1.ok === true && res1.results.length === 5, JSON.stringify(res1.results.find((r) => !r.ok) || {}));
ok('addStroke 返回自动编号', res1.results[0].result.id === 's1' && res1.results[1].result.id === 's2');
ok('分块结果含 B1/B2', ['B1', 'B2'].every((b) => res1.results[2].result.blocks.some((s) => s.startsWith(b))));
const png = res1.results[4].result.path;
ok('渲染落在画布 out/ 目录', png.includes(rec.id) && png.includes('out') && fs.existsSync(png));

/* --- C4 结构化错误与 hint --- */
console.log('\n[C4] 结构化错误');
const resU = await mgr.exec(rec.id, [{ op: 'notAnOp' }]);
ok('未知 op → UNKNOWN_OP + 可用 op 清单', resU.ok === false && resU.results[0].error.code === 'UNKNOWN_OP' && resU.results[0].error.hint.includes('addStroke'));
const resB = await mgr.exec(rec.id, [{ op: 'fillBlock', blockId: 'B99', color: '#000' }]);
ok('块不存在 → BLOCK_NOT_FOUND + 可用块清单', resB.ok === false && resB.results[0].error.code === 'BLOCK_NOT_FOUND' && resB.results[0].error.hint.includes('可用块'));
const resA = await mgr.exec(rec.id, [{ op: 'addStroke' }]);
ok('缺 points → INVALID_ARGS + 示例', resA.results[0].error.code === 'INVALID_ARGS' && resA.results[0].error.hint.includes('示例'));
ok('失败即停止并带 failed 下标', resB.failed === 0);
const resCont = await mgr.exec(rec.id, [
  { op: 'fillBlock', blockId: 'B99', color: '#000' },
  { op: 'listIds' },
], { continueOnError: true });
ok('continueOnError 跳过失败继续执行后续 op', resCont.ok === false && resCont.results.length === 2
  && resCont.results[0].ok === false && resCont.results[1].ok === true && resCont.failed === 0,
  JSON.stringify(resCont.results.map((r) => r.ok)));
const resP = await mgr.exec(rec.id, [{ op: 'renderPNG', out: '/tmp/a4sketch-evil.png' }]);
ok('越出工作区 → PATH_FORBIDDEN', resP.ok === false && resP.results[0].error.code === 'PATH_FORBIDDEN' && resP.results[0].error.hint.includes('工作区'));

/* --- C5 持久化与跨实例恢复 --- */
console.log('\n[C5] 持久化');
const mgr2 = new CanvasManager(HOME);
const q = mgr2.query('草图甲');
ok('新实例按别名恢复文档（2 条笔迹）', q.ids.strokes.length === 2, JSON.stringify(q.ids.strokes));
ok('query 含画布元信息与编号清单', q.canvas.id === rec.id && q.info.widthPx === 595 && Array.isArray(q.ids.blocks));

/* --- C5b 跨进程缓存失效（回归：曾导致 CLI 新建画布被长驻实例覆盖丢失） --- */
console.log('\n[C5b] 跨进程缓存失效');
const HOME_X = pathModule.resolve('out/canvas-xproc-home');
fs.rmSync(HOME_X, { recursive: true, force: true });
const resident = new CanvasManager(HOME_X); // 模拟 MCP 长驻进程
resident.list();                             // 先读一次，缓存住 index
const cliProc = new CanvasManager(HOME_X);   // 模拟 CLI 子进程
const cliRec = cliProc.create({ alias: 'cli-made', dpi: 72 });
const mcpRec = resident.create({ alias: 'mcp-made', dpi: 72 }); // 长驻实例随后创建
const xIds = resident.list().map((c) => c.id);
ok('长驻实例能看见子进程新建的画布（注册表按 mtime 失效）', xIds.includes(cliRec.id) && xIds.includes(mcpRec.id), JSON.stringify(xIds));
const fresh = new CanvasManager(HOME_X);     // 全新进程看到磁盘真实状态
ok('磁盘上两个画布都保留（无覆盖丢失）', fresh.list().length === 2, JSON.stringify(fresh.list().map((c) => c.alias)));

// 子进程改文档内容，长驻实例再次 get 时应重新加载
await cliProc.exec(cliRec.id, [{ op: 'addStroke', points: [{ x: 10, y: 10 }, { x: 90, y: 90 }], width: 5 }]);
resident.get(cliRec.id); // mtime 变化 → 重新加载
ok('长驻实例可见子进程对文档的改动（engine 按 mtime 失效）', resident.query(cliRec.id).ids.strokes.length === 1, JSON.stringify(resident.query(cliRec.id).ids.strokes));

/* --- C6 CLI 子进程 --- */
console.log('\n[C6] CLI（a4-sketch）');
const jNew = JSON.parse(execFileSync('node', ['cli.js', 'new', '--home', HOME, '--alias', 'CLI乙', '--dpi', '72'], { encoding: 'utf8' }));
ok('new → ok + cv_ 编号', jNew.ok === true && jNew.canvas.id.startsWith('cv_'));
const batch = { canvas: jNew.canvas.id, ops: [
  { op: 'addStroke', points: [{ x: 30, y: 30 }, { x: 500, y: 700 }], width: 8, color: '#1a2029' },
  { op: 'renderPNG' },
] };
const jRun = JSON.parse(execFileSync('node', ['cli.js', 'run', '--stdin', '--home', HOME], { encoding: 'utf8', input: JSON.stringify(batch) }));
ok('run --stdin → 两步成功', jRun.ok === true && jRun.results.length === 2, JSON.stringify(jRun.results.find((r) => !r.ok) || {}));
ok('run 落盘文件存在', fs.existsSync(jRun.results[1].result.path));
const jQuery = JSON.parse(execFileSync('node', ['cli.js', 'query', '--home', HOME, '--canvas', 'CLI乙'], { encoding: 'utf8' }));
ok('query 按别名可用', jQuery.ok === true && jQuery.ids.strokes.length === 1);
let exitStatus = 0;
try { execFileSync('node', ['cli.js', 'run', '--stdin', '--home', HOME], { encoding: 'utf8', input: JSON.stringify({ canvas: jNew.canvas.id, ops: [{ op: 'fillBlock', blockId: 'B99', color: '#000' }] }) }); } catch (e) { exitStatus = e.status; }
ok('业务错误退出码 1', exitStatus === 1, `实际 ${exitStatus}`);
let jCont = null;
try {
  execFileSync('node', ['cli.js', 'run', '--stdin', '--continue', '--home', HOME], { encoding: 'utf8', input: JSON.stringify({ canvas: jNew.canvas.id, ops: [{ op: 'fillBlock', blockId: 'B99', color: '#000' }, { op: 'listIds' }] }) });
} catch (e) { jCont = JSON.parse(e.stdout); }
ok('CLI run --continue 继续执行后续 op', jCont && jCont.ok === false && jCont.results.length === 2 && jCont.results[1].ok === true,
  JSON.stringify(jCont && jCont.results ? jCont.results.map((r) => r.ok) : jCont));
const jDel = JSON.parse(execFileSync('node', ['cli.js', 'delete', '--home', HOME, '--canvas', jNew.canvas.id], { encoding: 'utf8' }));
ok('delete → 目录移除', jDel.ok === true && !fs.existsSync(pathModule.join(HOME, jNew.canvas.id)));

/* --- C7 别名管理 --- */
console.log('\n[C7] 别名管理');
const rAlias = mgr.setAlias(rec.id, '新别名丙');
ok('setAlias 生效', rAlias.alias === '新别名丙' && mgr.resolve('新别名丙').id === rec.id);
mgr.clearAlias(rec.id);
const eClear = throws(() => mgr.resolve('新别名丙'));
ok('clearAlias 后按别名不可解析', eClear && eClear.code === 'UNKNOWN_CANVAS');

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

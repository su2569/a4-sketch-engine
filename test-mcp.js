// test-mcp.js — MCP stdio 服务端到端断言（JSON-RPC 握手 → 工具调用 → 图片内容）
import fs from 'fs';
import pathModule from 'path';
import { spawn } from 'child_process';
import readline from 'readline';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const HOME = pathModule.resolve('out/mcp-test-home');
fs.rmSync(HOME, { recursive: true, force: true });

const child = spawn('node', ['mcp-server.js', '--home', HOME], { stdio: ['pipe', 'pipe', 'pipe'] });
const rl = readline.createInterface({ input: child.stdout });
child.stderr.on('data', (d) => process.stderr.write(`[mcp-server] ${d}`));

const pending = new Map();
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});

const request = (id, method, params) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`MCP 响应超时: ${method}`)), 60000);
  pending.set(id, (res) => { clearTimeout(timer); resolve(res); });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
});

const text = (res) => JSON.parse(res.result.content.find((c) => c.type === 'text').text);

try {
  /* --- M1 握手 --- */
  console.log('\n[M1] MCP 握手');
  const init = await request(1, 'initialize', {
    protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'a4-test', version: '0.0.1' },
  });
  ok('initialize 返回 a4-sketch 服务信息', init.result?.serverInfo?.name === 'a4-sketch', JSON.stringify(init.result?.serverInfo || {}));
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  /* --- M2 工具清单 --- */
  console.log('\n[M2] 工具清单');
  const tools = await request(2, 'tools/list', {});
  const names = tools.result.tools.map((t) => t.name);
  ok('11 个工具全部注册', ['canvas_new', 'canvas_list', 'canvas_delete', 'canvas_alias', 'canvas_draw', 'canvas_render', 'canvas_query', 'canvas_vectorize', 'canvas_svg', 'canvas_edit', 'canvas_sequence'].every((n) => names.includes(n)), names.join(','));

  /* --- M3 新建画布 --- */
  console.log('\n[M3] canvas_new');
  const created = await request(3, 'tools/call', { name: 'canvas_new', arguments: { width: 300, height: 200, dpi: 72, alias: 'MCP丙' } });
  const cv = text(created);
  ok('canvas_new 返回编号与别名', cv.ok === true && cv.canvas.id.startsWith('cv_') && cv.canvas.alias === 'MCP丙', JSON.stringify(cv));
  const canvasId = cv.canvas.id;

  /* --- M4 一批操作 --- */
  console.log('\n[M4] canvas_draw');
  const drawn = await request(4, 'tools/call', {
    name: 'canvas_draw',
    arguments: { canvas: canvasId, ops: [
      { op: 'addStroke', points: [{ x: 40, y: 50 }, { x: 200, y: 120 }], width: 6, color: '#1a2029' },
      { op: 'autoDetectBlocks', tolerance: 30 },
      { op: 'fillBlock', blockId: 'B1', color: '#60a5fa', alpha: 0.4, mode: 'hull' },
      { op: 'renderPNG' },
    ] },
  });
  const drawRes = text(drawn);
  ok('四步操作全部成功', drawRes.ok === true && drawRes.okCount === 4, JSON.stringify(drawRes.results?.find((r) => !r.ok) || {}));
  ok('产物落在画布 out/ 目录', drawRes.results[3].result.path.includes(canvasId) && fs.existsSync(drawRes.results[3].result.path));

  /* --- M5 渲染返回图片 --- */
  console.log('\n[M5] canvas_render 可视反馈');
  const rendered = await request(5, 'tools/call', { name: 'canvas_render', arguments: { canvas: canvasId } });
  const img = rendered.result.content.find((c) => c.type === 'image');
  ok('返回 image 内容块', !!img && img.mimeType === 'image/png');
  ok('图片为有效 PNG（base64 魔数）', img && Buffer.from(img.data, 'base64').subarray(1, 4).toString() === 'PNG');
  const meta = JSON.parse(rendered.result.content.find((c) => c.type === 'text').text);
  ok('落盘路径与预览宽度信息齐全', meta.ok === true && fs.existsSync(meta.path) && meta.previewWidth > 0);
  const rendered2 = await request(9, 'tools/call', { name: 'canvas_render', arguments: { canvas: canvasId, antialias: 'ssaa', ssaaFactor: 1 } });
  ok('canvas_render 支持 antialias+ssaaFactor', !!rendered2.result?.content?.some((c) => c.type === 'image') && !rendered2.result?.isError);

  /* --- M6 查询 --- */
  console.log('\n[M6] canvas_query');
  const queried = await request(6, 'tools/call', { name: 'canvas_query', arguments: { canvas: 'MCP丙' } });
  const q = text(queried);
  ok('按别名查询：1 笔迹 + 1 块', q.ok === true && q.ids.strokes.length === 1 && q.ids.blocks.length >= 1, JSON.stringify(q.ids));

  /* --- M7 错误闭环（isError + hint） --- */
  console.log('\n[M7] 错误闭环');
  const bad = await request(7, 'tools/call', { name: 'canvas_draw', arguments: { canvas: canvasId, ops: [{ op: 'fillBlock', blockId: 'B99', color: '#000' }] } });
  const badRes = text(bad);
  ok('失败返回 isError + BLOCK_NOT_FOUND + hint', bad.result.isError === true && badRes.error.code === 'BLOCK_NOT_FOUND' && badRes.error.hint.includes('可用块'), JSON.stringify(badRes));

  /* --- M8 SVG 导入与形状索引编辑 --- */
  console.log('\n[M8] canvas_svg / canvas_edit');
  const svgRes = await request(10, 'tools/call', {
    name: 'canvas_svg',
    arguments: {
      canvas: canvasId,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect x="0" y="0" width="120" height="80" fill="#ff0000"/></svg>',
    },
  });
  const svgJson = text(svgRes);
  ok('canvas_svg 导入 SVG 字符串', svgJson.ok === true && svgJson.shapes === 1 && svgJson.width === 120, JSON.stringify(svgJson));
  const editRes = await request(11, 'tools/call', {
    name: 'canvas_edit',
    arguments: {
      canvas: canvasId,
      edits: [{ index: 0, operations: [{ id: 'added', d: 'M0 0 L10 0 L10 10 L0 10 Z', fill: '#00ff00' }] }],
    },
  });
  const editJson = text(editRes);
  ok('canvas_edit 按索引插入形状', editJson.ok === true && editJson.count === 2 && editJson.edits[0] === 'inserted 1 at 0', JSON.stringify(editJson));
  const editBad = await request(12, 'tools/call', {
    name: 'canvas_edit',
    arguments: { canvas: canvasId, edits: [{ index: 99, remove: 1 }] },
  });
  ok('canvas_edit 非法索引返回 isError', editBad.result.isError === true);

  /* --- M9 删除 --- */
  console.log('\n[M9] canvas_delete');
  const del = await request(8, 'tools/call', { name: 'canvas_delete', arguments: { canvas: canvasId } });
  ok('删除成功且目录移除', text(del).removed === canvasId && !fs.existsSync(pathModule.join(HOME, canvasId)));

  /* --- M10 canvas_sequence --- */
  console.log('\n[M10] canvas_sequence');
  const seq = await request(13, 'tools/call', {
    name: 'canvas_sequence',
    arguments: { calls: [
      { name: 'n', tool: 'canvas_new', args: { width: 200, height: 120, dpi: 72, alias: '序列甲' } },
      { name: 'd', tool: 'canvas_draw', args: { canvas: '${n.canvas.id}', ops: [
        { op: 'addStroke', points: [{ x: 10, y: 10 }, { x: 100, y: 60 }], width: 4, color: '#000' },
        { op: 'renderPNG' },
      ] } },
      { name: 'r', tool: 'canvas_render', args: { canvas: '${n.canvas.id}' } },
    ] },
  });
  const seqText = JSON.parse(seq.result.content.find((c) => c.type === 'text').text);
  ok('canvas_sequence 三步全部成功', seqText.ok === true && seqText.count === 3, JSON.stringify(seqText).slice(0, 300));
  ok('canvas_sequence 透传 image 块', seq.result.content.some((c) => c.type === 'image'));
  const seqCanvasId = seqText.results[0].result.canvas.id;
  ok('${n.canvas.id} 引用解析成功', seqText.results[1].result.ok === true && seqText.results[1].result.canvas === seqCanvasId);
  const seqRec = await request(14, 'tools/call', {
    name: 'canvas_sequence',
    arguments: { calls: [{ tool: 'canvas_sequence', args: { calls: [] } }] },
  });
  const seqRecRes = JSON.parse(seqRec.result.content.find((c) => c.type === 'text').text);
  ok('canvas_sequence 禁止递归', seqRec.result.isError === true && seqRecRes.error.code === 'RECURSION_FORBIDDEN', JSON.stringify(seqRecRes));
  const seqBad = await request(15, 'tools/call', {
    name: 'canvas_sequence',
    arguments: { calls: [{ tool: 'no_such_tool', args: {} }] },
  });
  const seqBadRes = JSON.parse(seqBad.result.content.find((c) => c.type === 'text').text);
  ok('canvas_sequence 未知工具返回 UNKNOWN_TOOL', seqBad.result.isError === true && seqBadRes.error.code === 'UNKNOWN_TOOL' && seqBadRes.error.hint.includes('canvas_new'), JSON.stringify(seqBadRes));
  const seqZod = await request(17, 'tools/call', {
    name: 'canvas_sequence',
    arguments: { calls: [{ tool: 'canvas_new', args: { width: 'abc' } }] },
  });
  const seqZodRes = JSON.parse(seqZod.result.content.find((c) => c.type === 'text').text);
  ok('canvas_sequence 参数校验失败 → INVALID_ARGS', seqZod.result.isError === true && seqZodRes.error.code === 'INVALID_ARGS', JSON.stringify(seqZodRes));
  const seqDel = await request(16, 'tools/call', { name: 'canvas_delete', arguments: { canvas: seqCanvasId } });
  ok('序列创建的画布可删除', text(seqDel).removed === seqCanvasId);
} catch (e) {
  fail++;
  console.log(`  ✗ 测试中断: ${e.message}`);
}

child.kill();
console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

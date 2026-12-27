// test-vectorize.js — 矢量化模块 / DSL 操作 / CLI 命令断言
// 用一张程序生成的小图（含纯色块 + 渐变 + 抗锯齿边）验证算法与集成，不依赖外部素材。
import fs from 'fs';
import pathModule from 'path';
import { execFileSync } from 'child_process';
import { createCanvas } from '@napi-rs/canvas';
import {
  rgbHex, medianFilter, histQuantize, normalizeOptions, cacheKeyFor,
  vectorizeImage, readShapes, VECTOR_VERSION, DEFAULTS,
} from './vectorize.js';
import { CanvasManager } from './canvas-manager.js';
import { OP_LIST } from './dsl.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const HOME = pathModule.resolve('out/vec-test-home');
const CACHE = pathModule.join(HOME, '.cache');
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(HOME, { recursive: true });

/* ---------- 生成测试图：三个纯色块 + 一条黑线 + 渐变 ---------- */
const W = 160, H = 120;
const srcPng = pathModule.join(HOME, 'src.png');
{
  const cv = createCanvas(W, H);
  const c = cv.getContext('2d');
  c.fillStyle = '#ffffff'; c.fillRect(0, 0, W, H);
  c.fillStyle = '#e11d48'; c.fillRect(10, 10, 50, 40);   // 红块
  c.fillStyle = '#2563eb'; c.fillRect(90, 10, 50, 40);   // 蓝块
  c.fillStyle = '#16a34a'; c.fillRect(10, 70, 60, 40);   // 绿块
  const g = c.createLinearGradient(90, 70, 140, 110);
  g.addColorStop(0, '#facc15'); g.addColorStop(1, '#7c3aed');
  c.fillStyle = g; c.fillRect(90, 70, 50, 40);           // 渐变块
  c.strokeStyle = '#000000'; c.lineWidth = 3;            // 黑线
  c.beginPath(); c.moveTo(20, 60); c.lineTo(140, 60); c.stroke();
  fs.writeFileSync(srcPng, cv.toBuffer('image/png'));
}

/* --- V1 基础工具函数 --- */
console.log('\n[V1] 基础工具函数');
ok('rgbHex 正常值', rgbHex(225, 29, 72) === '#e11d48', rgbHex(225, 29, 72));
ok('rgbHex 越界钳制', rgbHex(-5, 300, 128) === '#00ff80', rgbHex(-5, 300, 128));
ok('rgbHex 小数四舍五入', rgbHex(10.6, 20.4, 30.5) === '#0b141f', rgbHex(10.6, 20.4, 30.5));
ok('VECTOR_VERSION 已定义', typeof VECTOR_VERSION === 'string' && VECTOR_VERSION.length > 0, VECTOR_VERSION);
ok('DEFAULTS.median 默认 0（v12 平铺方案关闭滤波）', DEFAULTS.median === 0, String(DEFAULTS.median));
ok('DEFAULTS.colors 默认 512（准确度优先）', DEFAULTS.colors === 512, String(DEFAULTS.colors));
ok('DEFAULTS.minArea 默认 1（实测最优）', DEFAULTS.minArea === 1, String(DEFAULTS.minArea));

/* --- V2 参数归一化 --- */
console.log('\n[V2] 参数归一化');
{
  const n = normalizeOptions({});
  ok('空入参 → 全部默认值', n.colors === 512 && n.median === 0 && n.minArea === 1);
  const n2 = normalizeOptions({ colors: 8, median: 0, minArea: 0, strokeMin: 0 });
  ok('显式传 0 不会被默认值覆盖', n2.median === 0 && n2.minArea === 0 && n2.strokeMin === 0);
  const n3 = normalizeOptions({ colors: 99999 });
  ok('colors 上限钳制到 4096', n3.colors === 4096, String(n3.colors));
  const n4 = normalizeOptions({ colors: 1 });
  ok('colors 下限钳制到 2', n4.colors === 2, String(n4.colors));
  const n5 = normalizeOptions({ colors: 'abc', median: null });
  ok('非法值被忽略并回落默认', n5.colors === 512 && n5.median === 0);
}

/* --- V3 中值滤波 --- */
console.log('\n[V3] 中值滤波');
{
  const k = 3, w = 9, h = 9;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4] = 255; data[i * 4 + 1] = 255; data[i * 4 + 2] = 255; data[i * 4 + 3] = 255; }
  // 中心一个孤立亮点 → 3×3 中值应被邻居白色同化（本来全白，改中心为黑看是否被抹掉）
  const ci = ((4 * w) + 4) * 4;
  data[ci] = 0; data[ci + 1] = 0; data[ci + 2] = 0;
  const out = medianFilter({ width: w, height: h, data }, k);
  ok('孤立 1px 黑点被 3×3 中值抹除', out.data[ci] === 255 && out.data[ci + 1] === 255, String(out.data[ci]));
  ok('k<3 时原样返回（不复制）', medianFilter({ width: w, height: h, data }, 0).data === data);
  // 3px 粗黑线应保留
  const d2 = new Uint8ClampedArray(w * h * 4).fill(255);
  for (let y = 0; y < h; y++) for (let x = 3; x <= 5; x++) { const i = (y * w + x) * 4; d2[i] = 0; d2[i + 1] = 0; d2[i + 2] = 0; }
  const o2 = medianFilter({ width: w, height: h, data: d2 }, 3);
  const midIdx = ((4 * w) + 4) * 4;
  ok('3px 粗黑线中心保持为黑', o2.data[midIdx] === 0, String(o2.data[midIdx]));
}

/* --- V4 直方图量化 --- */
console.log('\n[V4] 直方图 k-means 量化');
{
  const { imageData } = await (async () => {
    const { loadImageData } = await import('./vectorize.js');
    return loadImageData(srcPng);
  })();
  const q = histQuantize(imageData, 8, { iters: 4, lutBits: 6 });
  ok('调色板色数不超过请求', q.palette.length > 0 && q.palette.length <= 8, String(q.palette.length));
  ok('每个中心都是合法 RGB', q.palette.every((p) => p.r >= 0 && p.r <= 255 && p.g >= 0 && p.g <= 255 && p.b >= 0 && p.b <= 255));
  ok('标签数 == 像素数且落在色号范围', q.labels.length === W * H && q.labels.every((l) => l >= 0 && l < q.palette.length));
  ok('主色为白色（占面积最大）', q.dominantHex === '#ffffff', q.dominantHex);
  // 确定性：同图同参数两次结果一致
  const q2 = histQuantize(imageData, 8, { iters: 4, lutBits: 6 });
  ok('量化确定性（同输入同输出）', JSON.stringify(q.palette) === JSON.stringify(q2.palette));
  // 稀有饱和色不被吞：红/蓝/绿都该有独立中心
  const near = (p, r, g, b) => Math.abs(p.r - r) + Math.abs(p.g - g) + Math.abs(p.b - b) < 60;
  ok('红色块拿到独立聚类中心', q.palette.some((p) => near(p, 225, 29, 72)));
  ok('蓝色块拿到独立聚类中心', q.palette.some((p) => near(p, 37, 99, 235)));
  ok('绿色块拿到独立聚类中心', q.palette.some((p) => near(p, 22, 163, 74)));
}

/* --- V5 缓存键 --- */
console.log('\n[V5] 缓存键');
{
  const n1 = normalizeOptions({});
  const k1 = cacheKeyFor(srcPng, n1);
  ok('缓存键为 16 位 hex', /^[0-9a-f]{16}$/.test(k1), k1);
  ok('同参数缓存键稳定', cacheKeyFor(srcPng, n1) === k1);
  const k2 = cacheKeyFor(srcPng, normalizeOptions({ colors: 32 }));
  ok('参数变化 → 缓存键变化', k1 !== k2);
  const k3 = cacheKeyFor(srcPng, normalizeOptions({ median: 3 }));
  ok('median 变化 → 缓存键变化', k1 !== k3);
  const k4 = cacheKeyFor(srcPng, normalizeOptions({ quantCycles: 2 }));
  ok('quantCycles 变化 → 缓存键变化', k1 !== k4);
  const k5 = cacheKeyFor(srcPng, normalizeOptions({ minArea: 2 }));
  ok('minArea 变化 → 缓存键变化', k1 !== k5);
  const k6 = cacheKeyFor(srcPng, normalizeOptions({ strokeMin: 99 }));
  ok('strokeMin 不影响缓存键（不生效）', k1 === k6);
}

/* --- V6 端到端矢量化 --- */
console.log('\n[V6] 端到端矢量化');
let vec;
{
  const logs = [];
  vec = await vectorizeImage(srcPng, CACHE, { colors: 16, median: 3 }, { log: (m) => logs.push(m) });
  ok('返回源图尺寸', vec.W === W && vec.H === H, `${vec.W}×${vec.H}`);
  ok('生成 NDJSON 缓存文件', fs.existsSync(vec.cacheFile));
  ok('生成 meta 元数据', fs.existsSync(vec.metaFile));
  ok('形状数 > 0', vec.shapes > 0, String(vec.shapes));
  ok('首次调用非缓存命中', vec.cached === false);
  ok('日志包含各阶段', logs.some((m) => m.includes('调色板')) && logs.some((m) => m.includes('流式矢量化')));

  const meta = JSON.parse(fs.readFileSync(vec.metaFile, 'utf8'));
  ok('meta 记录算法版本', meta.version === VECTOR_VERSION, meta.version);
  ok('meta 记录形状数与尺寸', meta.shapes === vec.shapes && meta.W === W && meta.H === H);
  ok('meta 记录主色', meta.dominantHex === '#ffffff', meta.dominantHex);
}

/* --- V7 形状流读取 --- */
console.log('\n[V7] 形状流读取');
{
  let n = 0, badD = 0, badFill = 0, withS = 0, dupFill = 0, relD = 0;
  const seen = new Set();
  for (const s of readShapes(vec.cacheFile)) {
    n++;
    if (typeof s.d !== 'string' || !s.d.startsWith('M') || !s.d.endsWith('Z')) badD++;
    if (typeof s.d === 'string' && /[hv]/.test(s.d)) relD++;
    if (typeof s.fill !== 'string' || !/^#[0-9a-f]{6}$/.test(s.fill)) badFill++;
    if (s.s !== undefined) withS++;
    if (seen.has(s.fill)) dupFill++; else seen.add(s.fill);
  }
  ok('读出的形状数 == 元数据形状数', n === vec.shapes, `${n} vs ${vec.shapes}`);
  ok('每条 d 都是合法 SVG 路径', badD === 0, `${badD} 条异常`);
  ok('每条 fill 都是 #rrggbb', badFill === 0, `${badFill} 条异常`);
  ok('v12 无 s 描边开关字段', withS === 0, `${withS} 条带 s`);
  ok('v12 使用相对 h/v 紧凑编码', relD > 0, `${relD} 条未使用`);
  ok('同色已合并（每色仅一行）', dupFill === 0, `${dupFill} 条重复色`);
}

/* --- V8 缓存复用与强制重算 --- */
console.log('\n[V8] 缓存复用');
{
  const again = await vectorizeImage(srcPng, CACHE, { colors: 16, median: 3 }, {});
  ok('同参数第二次 → 缓存命中', again.cached === true);
  ok('缓存命中形状数一致', again.shapes === vec.shapes);
  const forced = await vectorizeImage(srcPng, CACHE, { colors: 16, median: 3 }, { force: true });
  ok('force=true → 强制重算', forced.cached === false);
  const noCache = await vectorizeImage(srcPng, CACHE, { colors: 16, median: 3 }, { reuseCache: false });
  ok('reuseCache=false → 重算', noCache.cached === false);
}

/* --- V9 DSL 操作 --- */
console.log('\n[V9] DSL vectorizeImage');
ok('OP_LIST 含 vectorizeImage', OP_LIST.includes('vectorizeImage'));
{
  const mgr = new CanvasManager(HOME);
  const rec = mgr.create({ width: 320, height: 240, alias: '矢量甲' });
  const res = await mgr.exec(rec.id, [{ op: 'vectorizeImage', path: srcPng, colors: 16 }]);
  ok('DSL 执行成功', res.ok === true, JSON.stringify(res.results?.[0]?.error || ''));
  const r0 = res.results[0].result;
  ok('返回形状数与源图尺寸', r0.shapes > 0 && r0.width === W && r0.height === H);
  ok('画布已自动改成源图尺寸', r0.width === W && mgr.resolve(rec.id).widthPx === W, String(mgr.resolve(rec.id).widthPx));
  const q = mgr.query(rec.id);
  ok('形状已灌入引擎', q.shapes.length === r0.shapes, `${q.shapes.length} vs ${r0.shapes}`);
  ok('底图垫在 paper 层（默认 gapFill=blur）', q.canvas && mgr.get(rec.id).engine.doc.images.some((im) => im.layer === 'paper'));

  // 重复矢量化不应叠加底图
  await mgr.exec(rec.id, [{ op: 'vectorizeImage', path: srcPng, colors: 16 }]);
  const imgs = mgr.get(rec.id).engine.doc.images.filter((im) => im.layer === 'paper');
  ok('重复矢量化不叠加底图', imgs.length === 1, String(imgs.length));

  // 错误闭环
  const bad = await mgr.exec(rec.id, [{ op: 'vectorizeImage', path: 'no-such-file.png' }]);
  ok('源图不存在 → IMAGE_NOT_FOUND', bad.ok === false && bad.results[0].error.code === 'IMAGE_NOT_FOUND');
  const noPath = await mgr.exec(rec.id, [{ op: 'vectorizeImage' }]);
  ok('缺 path → INVALID_ARGS', noPath.ok === false && noPath.results[0].error.code === 'INVALID_ARGS');

  // fit=none 不改画布尺寸
  const rec2 = mgr.create({ width: 320, height: 240, alias: '矢量乙' });
  await mgr.exec(rec2.id, [{ op: 'vectorizeImage', path: srcPng, colors: 16, fit: 'none' }]);
  ok('fit=none 保持画布尺寸', mgr.resolve(rec2.id).widthPx === 320, String(mgr.resolve(rec2.id).widthPx));

  // 默认不描边：形状上不应出现 stroke（描边外扩会形成毛边）
  ok('默认 strokeWidth=0（不描边）', q.shapes.length > 0 && mgr.get(rec.id).engine.doc.shapes.every((s) => !s.stroke));

  // 显式 strokeWidth:1 才挂描边
  const rec3 = mgr.create({ width: 320, height: 240, alias: '矢量丙' });
  await mgr.exec(rec3.id, [{ op: 'vectorizeImage', path: srcPng, colors: 16, strokeWidth: 1 }]);
  ok('strokeWidth:1 时形状挂同色描边', mgr.get(rec3.id).engine.doc.shapes.some((s) => s.stroke));

  // strokeUnder 双通道：描边独立一批（无填色）全部垫在填色形状之下
  const rec4 = mgr.create({ width: 320, height: 240, alias: '矢量丁' });
  const suRes = await mgr.exec(rec4.id, [{ op: 'vectorizeImage', path: srcPng, colors: 16, strokeWidth: 2, strokeUnder: true, gapFill: 'white' }]);
  const suShapes = mgr.get(rec4.id).engine.doc.shapes;
  const suStroke = suShapes.filter((s) => s.fill == null && s.stroke);
  const suFill = suShapes.filter((s) => s.fill != null);
  ok('strokeUnder 生成独立描边批（无填色）', suRes.ok && suStroke.length > 0 && suStroke.every((s) => s.fill == null && s.stroke));
  ok('strokeUnder 描边 z 全部小于填色 z', suStroke.length > 0 && suFill.length > 0
    && Math.max(...suStroke.map((s) => s.z)) < Math.min(...suFill.map((s) => s.z)));
  const suRender = await mgr.exec(rec4.id, [{ op: 'renderPNG', out: 'out/su.png', antialias: 'ssaa' }]);
  ok('strokeUnder 可正常渲染', suRender.ok && fs.existsSync(suRender.results[0].result.path));

  // 渲染产物
  const rr = await mgr.exec(rec.id, [{ op: 'renderPNG', out: 'out/v.png' }]);
  ok('渲染落盘成功', rr.ok && fs.existsSync(rr.results[0].result.path));

  // 一次 undo 整体撤销矢量化（回归：曾压入修改后快照导致 undo 无效）
  const rec5 = mgr.create({ width: 320, height: 240, alias: '矢量戊' });
  await mgr.exec(rec5.id, [{ op: 'addShape', d: 'M0 0 L10 0 L10 10 Z', fill: '#000' }]);
  await mgr.exec(rec5.id, [{ op: 'vectorizeImage', path: srcPng, colors: 16, fit: 'none' }]);
  ok('矢量化后形状已灌入', mgr.get(rec5.id).engine.doc.shapes.length > 1);
  await mgr.exec(rec5.id, [{ op: 'undo' }]);
  ok('一次 undo 回到矢量化前的形状', mgr.get(rec5.id).engine.doc.shapes.length === 1, String(mgr.get(rec5.id).engine.doc.shapes.length));
}

/* --- V10 CLI --- */
console.log('\n[V10] CLI vectorize');
{
  const cliHome = pathModule.join(HOME, 'cli-home');
  const run = (args) => JSON.parse(execFileSync(process.execPath, ['cli.js', ...args, '--home', cliHome], { encoding: 'utf8' }));
  const created = run(['new', '--width', '320', '--height', '240', '--alias', 'cliv']);
  ok('CLI 建画布', created.ok === true);
  const vecRes = run(['vectorize', srcPng, '--canvas', 'cliv', '--colors', '16', '--render', '--out', 'out/c.png']);
  ok('CLI vectorize 成功', vecRes.ok === true, JSON.stringify(vecRes.results?.[0]?.error || ''));
  ok('CLI 返回形状数', vecRes.results[0].result.shapes > 0);
  ok('CLI --render 顺带渲染', vecRes.results[1]?.result?.path?.endsWith('c.png') === true);
  const vecRes2 = run(['vectorize', srcPng, '--canvas', 'cliv', '--colors', '16', '--stroke-width', '1',
    '--stroke-under', '--stroke-min', '0',
    '--quant-cycles', '2', '--no-replace', '--render', '--out', 'out/c2.png', '--ssaa-factor', '1']);
  ok('CLI 透传新增矢量化参数成功', vecRes2.ok === true, JSON.stringify(vecRes2.results?.[0]?.error || ''));
  ok('CLI renderPNG 结果可落盘', vecRes2.results[1]?.result?.path?.endsWith('c2.png') === true);
  const noCanvas = (() => { try { return run(['vectorize', srcPng]); } catch (e) { return JSON.parse(e.stdout); } })();
  ok('CLI 缺 --canvas → 报错', noCanvas.ok === false && noCanvas.error.code === 'INVALID_ARGS');
}

/* --- V11 image2shapes.js CLI（独立脚本入口） --- */
console.log('\n[V11] image2shapes CLI');
{
  const outPng = pathModule.join(HOME, 'i2s.png');
  const outJson = pathModule.join(HOME, 'i2s.json');
  const stdout = execFileSync(process.execPath, [
    'image2shapes.js', srcPng, outPng,
    '--colors', '16', '--stroke-width', '0', '--aa', 'none', '--gap-fill', 'white',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const stats = JSON.parse(fs.readFileSync(outJson, 'utf8'));
  ok('image2shapes 产出 PNG 与统计 JSON', fs.existsSync(outPng) && fs.existsSync(outJson));
  ok('统计记录 colors/strokeWidth/aa/gapFill', stats.colors === 16 && stats.strokeWidth === 0 && stats.aa === 'none' && stats.gapFill === 'white', JSON.stringify(stats));
  ok('统计含 MAE 与形状数', typeof stats.mae === 'number' && stats.shapes > 0, `mae=${stats.mae} shapes=${stats.shapes}`);
  ok('stdout 打印 MAE 行', stdout.includes('MAE'));
  const badFlag = (() => {
    try { execFileSync(process.execPath, ['image2shapes.js', srcPng, outPng, '--nonsense', '1'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return ''; }
    catch (e) { return String(e.stderr || e.message); }
  })();
  ok('未知参数 → 报错退出', badFlag.includes('未知参数'), badFlag);
}

console.log(`\n合计：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);

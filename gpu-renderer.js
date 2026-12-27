// gpu-renderer.js — GPU 渲染后端（headless Edge/Chrome + WebGL2）
// 精度约定：CPU 端几何/坐标全程双精度（JS number），只在交给 GPU 时转成单精度
// （GLSL highp float / float32 运算）。GPU 负责 SSAA 降采样与 FXAA 后处理。
// 若本机没有可用的 Edge/Chrome 或 WebGL2，调用方回退到 CPU 渲染。

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import pathModule from 'node:path';
import http from 'node:http';

/** GPU 路径允许的最大源像素数（超采样后），超出则回退 CPU 分块渲染 */
const MAX_GPU_PIXELS = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT = 120000;

const BROWSER_CANDIDATES = [
  process.env.A4_SKETCH_BROWSER,
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/microsoft-edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

/** 查找本机可用的 Edge/Chrome 可执行文件，找不到返回 null */
export function findBrowser() {
  for (const p of BROWSER_CANDIDATES) {
    try {
      if (fs.existsSync(p)) return p;
    } catch { /* ignore */ }
  }
  return null;
}

function sendJson(res, obj, code = 200) {
  const b = Buffer.from(JSON.stringify(obj));
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': b.length });
  res.end(b);
}

const PAGE_HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<style>html,body{margin:0;background:#000;overflow:hidden}canvas{display:block}</style>
</head><body><canvas id="c"></canvas>
<script>
(async function () {
  function post(u, b) { return fetch(u, { method: 'POST', body: b }); }
  try {
    var spec = await (await fetch('/spec')).json();
    var ab = await (await fetch('/scene')).arrayBuffer();
    var src = new Uint8Array(ab);
    var sw = spec.srcW, sh = spec.srcH, F = spec.factor, outW = spec.outW, outH = spec.outH, useFxaa = spec.fxaa;
    var canvas = document.getElementById('c');
    canvas.width = outW; canvas.height = outH;
    var gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false, alpha: true, premultipliedAlpha: false });
    if (!gl) { await post('/error', 'NO_WEBGL2'); return; }
    var dbg = gl.getExtension('WEBGL_debug_renderer_info');
    var gpu = {
      renderer: gl.getParameter(gl.RENDERER),
      vendor: gl.getParameter(gl.VENDOR),
      unmasked: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
      maxTex: gl.getParameter(gl.MAX_TEXTURE_SIZE)
    };
    // 单精度边界：CPU 双精度渲染出的 RGBA 像素上传 GPU，着色器内全程 float32 运算
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, sw, sh, 0, gl.RGBA, gl.UNSIGNED_BYTE, src);
    var vsSrc = ['#version 300 es',
      'void main(){',
      '  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);',
      '  gl_Position = vec4(p, 0.0, 1.0);',
      '}'].join('\\n');
    var fsSrc = ['#version 300 es',
      'precision highp float;',
      'uniform sampler2D uSrc;',
      'uniform ivec2 uSrcSize;',
      'uniform int uFactor;',
      'uniform int uFxaa;',
      'out vec4 oColor;',
      'vec4 texel(ivec2 p){ return texelFetch(uSrc, clamp(p, ivec2(0), uSrcSize - 1), 0); }',
      'float luma(vec3 c){ return dot(c, vec3(0.299, 0.587, 0.114)); }',
      'void main(){',
      '  ivec2 op = ivec2(gl_FragCoord.xy);',
      '  ivec2 base = op * uFactor;',
      '  vec4 acc = vec4(0.0);',
      '  int n = 0;',
      '  for (int y = 0; y < 8; y++) {',
      '    if (y >= uFactor) break;',
      '    for (int x = 0; x < 8; x++) {',
      '      if (x >= uFactor) break;',
      '      acc += texel(base + ivec2(x, y));',
      '      n++;',
      '    }',
      '  }',
      '  vec4 c4 = acc / float(max(n, 1));',
      '  vec3 c = c4.rgb;',
      '  if (uFxaa == 1) {',
      '    ivec2 ctr = base + ivec2(uFactor / 2);',
      '    float lc = luma(c);',
      '    float ln = luma(texel(ctr + ivec2(0, -uFactor)).rgb);',
      '    float ls = luma(texel(ctr + ivec2(0, uFactor)).rgb);',
      '    float lw = luma(texel(ctr + ivec2(-uFactor, 0)).rgb);',
      '    float le = luma(texel(ctr + ivec2(uFactor, 0)).rgb);',
      '    float lmin = min(lc, min(min(ln, ls), min(lw, le)));',
      '    float lmax = max(lc, max(max(ln, ls), max(lw, le)));',
      '    if (lmax - lmin >= max(12.0 / 255.0, lmax * 0.10)) {',
      '      vec3 ca;',
      '      vec3 cb;',
      '      if (abs(le - lw) >= abs(ls - ln)) { ca = texel(ctr + ivec2(-uFactor, 0)).rgb; cb = texel(ctr + ivec2(uFactor, 0)).rgb; }',
      '      else { ca = texel(ctr + ivec2(0, -uFactor)).rgb; cb = texel(ctr + ivec2(0, uFactor)).rgb; }',
      '      c = c * 0.5 + (ca + cb) * 0.25;',
      '    }',
      '  }',
      '  oColor = vec4(c, c4.a);',
      '}'].join('\\n');
    function compile(type, srcText) {
      var s = gl.createShader(type);
      gl.shaderSource(s, srcText);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      return s;
    }
    var prog = gl.createProgram();
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(gl.getUniformLocation(prog, 'uSrc'), 0);
    gl.uniform2i(gl.getUniformLocation(prog, 'uSrcSize'), sw, sh);
    gl.uniform1i(gl.getUniformLocation(prog, 'uFactor'), F);
    gl.uniform1i(gl.getUniformLocation(prog, 'uFxaa'), useFxaa ? 1 : 0);
    gl.viewport(0, 0, outW, outH);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    var glErr = gl.getError();
    if (glErr) throw new Error('webgl error: 0x' + glErr.toString(16));
    await post('/info', JSON.stringify(gpu));
    var blob = await new Promise(function (res) { canvas.toBlob(res, 'image/png'); });
    if (!blob) throw new Error('toBlob 返回空');
    await post('/result', blob);
  } catch (e) {
    try { await post('/error', String(e && e.message || e)); } catch (e2) {}
  }
})();
</script></body></html>`;

/**
 * 用 GPU（WebGL2）渲染并导出 PNG。
 * @param {import('./sketch-engine.js').SketchEngine} engine
 * @param {string} outPath 输出 PNG 路径
 * @param {object} opts { antialias, ssaaFactor, scale, dpi, timeout, updateCanvas }
 * @returns {Promise<{path:string, renderer:'gpu', width:number, height:number, antialias:string, ssaaFactor:number, gpu:object|null, canvasUpdated:boolean}>}
 */
export async function gpuRenderPNG(engine, outPath, opts = {}) {
  const browser = findBrowser();
  if (!browser) {
    throw new Error('GPU 渲染不可用：未找到 Edge/Chrome（可用环境变量 A4_SKETCH_BROWSER 指定浏览器路径）');
  }

  const aa = opts.antialias || engine.antialias || 'none';
  const useSSAA = aa === 'ssaa' || aa === 'ssaa+fxaa';
  const fxaa = aa === 'fxaa' || aa === 'ssaa+fxaa';
  const F = useSSAA ? Math.max(1, Math.round(Number(opts.ssaaFactor || engine.ssaaFactor || 2))) : 1;
  const scaleRaw = opts.scale != null ? Number(opts.scale)
    : (opts.dpi != null ? Number(opts.dpi) / (engine.dpi || 300) : 1);
  const S = Number.isFinite(scaleRaw) && scaleRaw > 0 ? scaleRaw : 1;
  const outW = Math.max(1, Math.round(engine.width * S));
  const outH = Math.max(1, Math.round(engine.height * S));
  const srcW = outW * F, srcH = outH * F;
  if (srcW * srcH > MAX_GPU_PIXELS) {
    throw new Error(`GPU 渲染输入过大（${srcW}×${srcH} 超过 ${MAX_GPU_PIXELS} 像素上限），请降低 scale/ssaaFactor 或改用 CPU 分块导出`);
  }

  // CPU 双精度几何 → 超采样源像素；随后交给 GPU 做 float32 降采样/FXAA
  const srcCanvas = engine._renderOutputCanvas(srcW, srcH);
  const scene = srcCanvas.getContext('2d').getImageData(0, 0, srcW, srcH).data;
  const spec = { srcW, srcH, outW, outH, factor: F, fxaa };

  return await new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(pathModule.join(os.tmpdir(), 'a4-gpu-'));
    const timeoutMs = Math.max(5000, Number(opts.timeout) || DEFAULT_TIMEOUT);
    let child = null;
    let settled = false;
    let info = null;
    let timer = null;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (child) child.kill(); } catch { /* ignore */ }
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
      try { server.close(); } catch { /* ignore */ }
      if (err) reject(err); else resolve(result);
    };

    const server = http.createServer((req, res) => {
      let u;
      try { u = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); res.end(); return; }
      if (req.method === 'GET' && u.pathname === '/') {
        const b = Buffer.from(PAGE_HTML);
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': b.length });
        res.end(b);
        return;
      }
      if (req.method === 'GET' && u.pathname === '/spec') { sendJson(res, spec); return; }
      if (req.method === 'GET' && u.pathname === '/scene') {
        const b = Buffer.from(scene.buffer, scene.byteOffset, scene.byteLength);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': b.length });
        res.end(b);
        return;
      }
      if (req.method === 'POST' && u.pathname === '/info') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          try { info = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
          res.writeHead(204); res.end();
        });
        return;
      }
      if (req.method === 'POST' && u.pathname === '/result') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const png = Buffer.concat(chunks);
          res.writeHead(204); res.end();
          try {
            engine._ensureDir(outPath);
            fs.writeFileSync(outPath, png);
            const updated = opts.updateCanvas !== false;
            if (updated) engine._syncPreviewFromCanvas(srcCanvas);
            finish(null, {
              path: outPath, renderer: 'gpu', width: outW, height: outH,
              antialias: aa, ssaaFactor: F, gpu: info || null, canvasUpdated: updated,
            });
          } catch (e) { finish(e); }
        });
        return;
      }
      if (req.method === 'POST' && u.pathname === '/error') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const msg = Buffer.concat(chunks).toString('utf8');
          res.writeHead(204); res.end();
          finish(new Error(`GPU 渲染页面执行失败: ${msg}`));
        });
        return;
      }
      res.writeHead(404); res.end();
    });

    server.on('error', (e) => finish(e));
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      const args = [
        '--headless=new', '--disable-gpu-sandbox', '--no-sandbox',
        '--use-gl=angle', '--ignore-gpu-blocklist',
        '--disable-dev-shm-usage', '--disable-extensions', '--no-first-run',
        '--no-default-browser-check', '--disable-background-networking',
        `--user-data-dir=${pathModule.join(tmpDir, 'profile')}`,
        '--window-size=800,600',
        `http://127.0.0.1:${port}/`,
      ];
      child = spawn(browser, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
      child.stderr.on('data', () => { /* 丢弃浏览器 stderr，避免管道背压 */ });
      child.on('error', (e) => finish(new Error(`启动浏览器失败: ${e.message}`)));
      child.on('exit', (code) => {
        if (!settled) finish(new Error(`GPU 渲染进程提前退出（code=${code}）`));
      });
      timer = setTimeout(() => finish(new Error(`GPU 渲染超时（>${timeoutMs}ms）`)), timeoutMs);
    });
  });
}

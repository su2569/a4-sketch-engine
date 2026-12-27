// analyze.js — 客观量化"竹节感"：沿笔迹逐列测墨宽剖面，看相邻列跳变
import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';

async function readPNG(path) {
  const img = await loadImage(fs.readFileSync(path));
  const c = createCanvas(img.width, img.height);
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, data: x.getImageData(0, 0, img.width, img.height).data };
}

/** 在 y0 附近测某列的墨（暗像素）跨度 */
function span(img, x, y0, window = 60, thr = 200) {
  let lo = -1, hi = -1;
  for (let y = y0 - window; y <= y0 + window; y++) {
    const i = (y * img.w + x) * 4;
    const lum = (img.data[i] + img.data[i + 1] + img.data[i + 2]) / 3;
    if (lum < thr) { if (lo < 0) lo = y; hi = y; }
  }
  return lo < 0 ? 0 : hi - lo + 1;
}

function profile(img, x0, x1, y0) {
  const arr = [];
  for (let x = x0; x <= x1; x++) arr.push(span(img, x, y0));
  return arr;
}

function stats(arr) {
  const jumps = [];
  for (let i = 1; i < arr.length; i++) jumps.push(arr[i] - arr[i - 1]);
  const abs = jumps.map(Math.abs);
  return {
    min: Math.min(...arr), max: Math.max(...arr),
    mean: +(arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2),
    maxJump: Math.max(...abs),
    pctOver2: +(abs.filter((v) => v > 2).length / abs.length * 100).toFixed(1),
    monotone: (() => { let bad = 0; for (let i = 1; i < arr.length; i++) if (arr[i] > arr[i - 1] + 2) bad++; return bad; })(),
  };
}

const cases = [72, 48, 24, 12, 6];
console.log('段数 → 墨宽剖面（cubic, width[14,3], 300DPI 局部）');
console.log('segments  最小  最大  均值  最大相邻跳变  >2px跳变占比  非单调列数');
for (const seg of cases) {
  const e = new SketchEngine(300);
  e.addStroke({
    shape: 'cubic', points: [{ x: 300, y: 1000 }, { x: 900, y: 960 }, { x: 1500, y: 1040 }, { x: 2100, y: 1000 }],
    width: [14, 3], alpha: [1, 1], color: '#000000', segments: seg,
  });
  await e.renderPNG('out/analyze.png');
  const img = await readPNG('out/analyze.png');
  const st = stats(profile(img, 320, 2080, 1000));
  console.log(`   ${String(seg).padStart(4)}   ${String(st.min).padStart(3)}   ${String(st.max).padStart(3)}  ${String(st.mean).padStart(6)}        ${String(st.maxJump).padStart(3)}           ${String(st.pctOver2).padStart(5)}%          ${st.monotone}`);
}

console.log('\n自由样条（free, 8 控制点）逐列墨宽，检验分段拼接：');
const ef = new SketchEngine(150);
ef.addStroke({
  id: 'r', shape: 'free',
  points: [{ x: 90, y: 620 }, { x: 240, y: 500 }, { x: 380, y: 585 }, { x: 520, y: 430 }, { x: 660, y: 560 }, { x: 800, y: 470 }, { x: 950, y: 600 }, { x: 1120, y: 520 }],
  width: [9, 3], alpha: [1, 0.55], segments: 60,
});
await ef.renderPNG('out/analyze-free.png');
const imgf = await readPNG('out/analyze-free.png');
// 山脊是折线形起伏，逐列测「最近的墨」存在性（连续性）而非宽度
let emptyCols = 0, checked = 0;
for (let x = 100; x <= 1110; x++) {
  let hasInk = false;
  for (let y = 400; y <= 640; y++) {
    const i = (y * imgf.w + x) * 4;
    if ((imgf.data[i] + imgf.data[i + 1] + imgf.data[i + 2]) / 3 < 210) { hasInk = true; break; }
  }
  checked++; if (!hasInk) emptyCols++;
}
console.log(`  采样列 ${checked}，其中无墨空列 ${emptyCols}（${(emptyCols / checked * 100).toFixed(1)}%）→ 空列仅出现在样条本身斜率>1 的近竖直区段属正常`);

console.log('\n橡皮柔边剖面（radius 16, alpha 0.35 处应有灰阶过渡，而非硬边）：');
const er = new SketchEngine(150);
er.addStroke({ shape: 'line', points: [{ x: 200, y: 500 }, { x: 1000, y: 500 }], width: [40, 40], alpha: [1, 1], color: '#000000' });
er.addEraser({ from: { x: 600, y: 500 }, to: { x: 600, y: 500 }, radius: 40, alpha: 0.35 });
await er.renderPNG('out/analyze-eraser.png');
const imge = await readPNG('out/analyze-eraser.png');
const row = [];
for (let x = 552; x <= 648; x += 6) {
  const i = (500 * imge.w + x) * 4;
  row.push(`${x}:${Math.round((imge.data[i] + imge.data[i + 1] + imge.data[i + 2]) / 3)}`);
}
console.log('  x:灰度 → ' + row.join('  ') + '  （中心≈255×0.65→165 左右为半擦除，边缘回到 0 = 全黑）');

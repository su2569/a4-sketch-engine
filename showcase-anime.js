// showcase-anime.js — 用「精确形状 + 渐变 + 剪切图层」画一张赛璐璐风格少女
// 验证三项缺陷的修复在真实复杂画面上的效果。
import fs from 'fs';
import { SketchEngine } from './sketch-engine.js';

const W = 900, H = 1200;
const e = new SketchEngine({ width: W, height: H, background: '#fdf6f9' });

// ---------- 图层 0：背景星星（精确小形状） ----------
const star = (cx, cy, r) => {
  const p = [];
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * 0.45 : r;
    const a = (i / 10) * 2 * Math.PI - Math.PI / 2;
    p.push({ x: cx + rr * Math.cos(a), y: cy + rr * Math.sin(a) });
  }
  return p;
};
const stars = [[120, 140, 18], [760, 180, 24], [820, 420, 14], [90, 520, 16], [700, 90, 12], [180, 320, 10], [780, 700, 18]];
stars.forEach((s, i) => e.addShape({
  id: `star${i}`, points: star(...s), smooth: false, layer: 'top',
  fill: { type: 'linear', from: { x: s[0] - s[2], y: s[1] - s[2] }, to: { x: s[0] + s[2], y: s[1] + s[2] }, stops: [[0, '#fde68a'], [1, '#fbbf24']] },
  z: 1,
}));

// ---------- 图层 1：头发后层（蓝紫渐变） ----------
e.addShape({
  id: 'hair-back', layer: 'ink',
  points: [
    { x: 250, y: 520 }, { x: 225, y: 330 }, { x: 300, y: 200 }, { x: 450, y: 160 },
    { x: 600, y: 200 }, { x: 675, y: 330 }, { x: 650, y: 520 }, { x: 690, y: 760 },
    { x: 600, y: 700 }, { x: 300, y: 700 }, { x: 210, y: 760 },
  ],
  smooth: 'catmull', z: 2,
  fill: { type: 'linear', from: { x: 250, y: 200 }, to: { x: 650, y: 760 }, stops: [[0, '#3b82f6'], [0.5, '#6366f1'], [1, '#a855f7']] },
});

// 头发后层暗部（clip 在头发内，赛璐璐阴影）
e.addShape({
  id: 'hair-back-shade', layer: 'ink',
  points: [{ x: 200, y: 480 }, { x: 700, y: 480 }, { x: 700, y: 800 }, { x: 200, y: 800 }],
  smooth: false, z: 3, fillAlpha: 0.22, fill: '#1e1b4b', clipTo: 'hair-back',
});

// ---------- 图层 2：身体与衣服 ----------
// 脖子
e.addShape({ id: 'neck', layer: 'ink', smooth: false, z: 4, fill: '#fde2c8',
  points: [{ x: 415, y: 560 }, { x: 485, y: 560 }, { x: 490, y: 640 }, { x: 410, y: 640 }] });

// 上衣（衣领 + 身体）—— 不规则闭合区域精确填充
e.addShape({
  id: 'body', layer: 'ink', smooth: 'catmull', z: 5,
  points: [
    { x: 330, y: 620 }, { x: 410, y: 640 }, { x: 450, y: 690 }, { x: 490, y: 640 }, { x: 570, y: 620 },
    { x: 620, y: 700 }, { x: 600, y: 880 }, { x: 560, y: 900 }, { x: 340, y: 900 }, { x: 300, y: 880 }, { x: 280, y: 700 },
  ],
  fill: { type: 'linear', from: { x: 300, y: 620 }, to: { x: 600, y: 900 }, stops: [[0, '#ffffff'], [0.55, '#fbcfe8'], [1, '#f472b6']] },
});
// 衣领（V 领，深色）—— 精确多边形
e.addShape({
  id: 'collar', layer: 'ink', smooth: false, z: 6, fill: '#be185d',
  points: [{ x: 400, y: 628 }, { x: 450, y: 700 }, { x: 500, y: 628 }, { x: 480, y: 620 }, { x: 450, y: 668 }, { x: 420, y: 620 }],
});
// 衣服暗部（clip 在身体内）
e.addShape({
  id: 'body-shade', layer: 'ink', smooth: false, z: 7, fillAlpha: 0.28, fill: '#9d174d', clipTo: 'body',
  points: [{ x: 280, y: 800 }, { x: 620, y: 800 }, { x: 620, y: 920 }, { x: 280, y: 920 }],
});

// ---------- 图层 3：脸 ----------
e.addShape({
  id: 'face', layer: 'ink', smooth: 'catmull', z: 8, fill: '#fde8d7',
  points: [
    { x: 330, y: 380 }, { x: 320, y: 470 }, { x: 360, y: 550 }, { x: 450, y: 585 },
    { x: 540, y: 550 }, { x: 580, y: 470 }, { x: 570, y: 380 }, { x: 450, y: 340 },
  ],
});
// 腮红（椭圆近似，clip 在脸内）
const ellipse = (cx, cy, rx, ry, n = 16) => Array.from({ length: n }, (_, i) => ({ x: cx + rx * Math.cos(i / n * 2 * Math.PI), y: cy + ry * Math.sin(i / n * 2 * Math.PI) }));
e.addShape({ id: 'blushL', layer: 'ink', smooth: 'catmull', z: 9, fillAlpha: 0.5, fill: '#fb7185', points: ellipse(380, 490, 34, 16), clipTo: 'face' });
e.addShape({ id: 'blushR', layer: 'ink', smooth: 'catmull', z: 9, fillAlpha: 0.5, fill: '#fb7185', points: ellipse(520, 490, 34, 16), clipTo: 'face' });
// 眼睛
e.addShape({ id: 'eyeL', layer: 'ink', smooth: 'catmull', z: 10, fill: '#312e81', points: ellipse(385, 455, 20, 26) });
e.addShape({ id: 'eyeR', layer: 'ink', smooth: 'catmull', z: 10, fill: '#312e81', points: ellipse(515, 455, 20, 26) });
e.addShape({ id: 'eyeL-hi', layer: 'ink', smooth: 'catmull', z: 11, fill: '#ffffff', points: ellipse(379, 447, 7, 9) });
e.addShape({ id: 'eyeR-hi', layer: 'ink', smooth: 'catmull', z: 11, fill: '#ffffff', points: ellipse(509, 447, 7, 9) });
// 嘴
e.addShape({ id: 'mouth', layer: 'ink', smooth: 'catmull', z: 11, fill: '#e11d48', points: [{ x: 442, y: 520 }, { x: 458, y: 520 }, { x: 450, y: 530 }] });

// ---------- 图层 4：头发前层（刘海，盖住额头） ----------
e.addShape({
  id: 'hair-front', layer: 'ink', smooth: 'catmull', z: 12,
  points: [
    { x: 315, y: 400 }, { x: 300, y: 300 }, { x: 380, y: 220 }, { x: 450, y: 200 },
    { x: 520, y: 220 }, { x: 600, y: 300 }, { x: 585, y: 400 },
    { x: 545, y: 350 }, { x: 520, y: 420 }, { x: 480, y: 350 },
    { x: 450, y: 430 }, { x: 420, y: 350 }, { x: 380, y: 420 }, { x: 355, y: 350 },
  ],
  fill: { type: 'linear', from: { x: 320, y: 220 }, to: { x: 580, y: 430 }, stops: [[0, '#60a5fa'], [0.6, '#818cf8'], [1, '#c084fc']] },
});
// 刘海高光（clip 在刘海内，赛璐璐亮部）
e.addShape({
  id: 'hair-hi', layer: 'ink', smooth: false, z: 13, fillAlpha: 0.45, fill: '#dbeafe', clipTo: 'hair-front',
  points: [{ x: 330, y: 250 }, { x: 560, y: 250 }, { x: 560, y: 310 }, { x: 330, y: 310 }],
});

// ---------- 图层 5：发饰（蝴蝶结，顶层） ----------
e.addShape({ id: 'bowL', layer: 'ink', smooth: 'catmull', z: 14, fill: '#f43f5e', points: [{ x: 560, y: 260 }, { x: 630, y: 230 }, { x: 640, y: 310 }, { x: 565, y: 300 }] });
e.addShape({ id: 'bowR', layer: 'ink', smooth: 'catmull', z: 14, fill: '#f43f5e', points: [{ x: 570, y: 260 }, { x: 640, y: 250 }, { x: 620, y: 320 }, { x: 570, y: 300 }] });
e.addShape({ id: 'bowC', layer: 'ink', smooth: 'catmull', z: 15, fill: '#be123c', points: ellipse(570, 282, 18, 18) });

// ---------- 裙摆（最下方，不规则褶皱精确填充） ----------
e.addShape({
  id: 'skirt', layer: 'ink', smooth: 'catmull', z: 5,
  points: [
    { x: 340, y: 880 }, { x: 560, y: 880 }, { x: 680, y: 1120 },
    { x: 620, y: 1090 }, { x: 560, y: 1130 }, { x: 500, y: 1090 },
    { x: 450, y: 1135 }, { x: 390, y: 1090 }, { x: 330, y: 1130 }, { x: 270, y: 1120 },
  ],
  fill: { type: 'linear', from: { x: 300, y: 880 }, to: { x: 640, y: 1130 }, stops: [[0, '#fbcfe8'], [1, '#db2777']] },
});
// 裙摆褶皱阴影（clip）
e.addShape({
  id: 'skirt-shade', layer: 'ink', smooth: false, z: 6, fillAlpha: 0.25, fill: '#831843', clipTo: 'skirt',
  points: [{ x: 440, y: 880 }, { x: 480, y: 880 }, { x: 560, y: 1140 }, { x: 500, y: 1140 }],
});

await e.renderPNG('out/展示-少女插画.png', { antialias: 'ssaa+fxaa', ssaaFactor: 2 });
console.log('生成：展示-少女插画.png');
console.log('形状数：', e.doc.shapes.length, ' 图层分布：', JSON.stringify(
  e.doc.shapes.reduce((a, s) => (a[s.layer] = (a[s.layer] || 0) + 1, a), {})
));

// showcase-catgirl.js — 用「精确形状 + 渐变 + 剪切 + z 图层」复刻一张复杂猫耳少女立绘
// 综合验证：不规则闭合填充、linear/radial 渐变、clip 限定明暗、严格图层顺序、开放路径描边发丝。
import fs from 'fs';
import { SketchEngine } from './sketch-engine.js';

const W = 640, H = 1180;
const e = new SketchEngine({ width: W, height: H, background: '#ffffff' });

// ---------- 辅助 ----------
const P = (x, y) => ({ x, y });
const L = (from, to, stops) => ({ type: 'linear', from, to, stops });
const R = (center, r0, r1, stops) => ({ type: 'radial', from: center, to: center, r0, r1, stops });
const ellipse = (cx, cy, rx, ry, n = 20, rot = 0) => Array.from({ length: n }, (_, i) => {
  const a = (i / n) * Math.PI * 2;
  const x = rx * Math.cos(a), y = ry * Math.sin(a);
  return P(cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot));
});
// 四角星 / 宝石（尖角，不平滑）
const gem = (cx, cy, r, k = 0.24) => [
  P(cx, cy - r), P(cx + r * k, cy - r * k), P(cx + r, cy), P(cx + r * k, cy + r * k),
  P(cx, cy + r), P(cx - r * k, cy + r * k), P(cx - r, cy), P(cx - r * k, cy - r * k),
];
// 十字闪光
const spark = (cx, cy, r) => [
  P(cx, cy - r), P(cx + r * 0.12, cy - r * 0.12), P(cx + r, cy), P(cx + r * 0.12, cy + r * 0.12),
  P(cx, cy + r), P(cx - r * 0.12, cy + r * 0.12), P(cx - r, cy), P(cx - r * 0.12, cy - r * 0.12),
];
const S = (def) => e.addShape({ layer: 'ink', smooth: 'catmull', ...def });

// 头发渐变（贯穿全发的蓝→紫→粉）
const hairGrad = (a, b) => L(a, b, [[0, '#5b6cf5'], [0.34, '#8b5cf6'], [0.66, '#b06cf0'], [1, '#f0a6f7']]);
const cloakGrad = (a, b) => L(a, b, [[0, '#2b2a6e'], [0.5, '#3b2f86'], [1, '#1d1a4a']]);
const skinGrad = (a, b) => L(a, b, [[0, '#ffe9dc'], [0.6, '#ffddca'], [1, '#f7c6bb']]);

// ============================================================
// 图层 0：背景漂浮星星（立体渐变宝石 + 十字闪光）
// ============================================================
[
  { x: 96, y: 300, r: 40, c: ['#a7f3ff', '#22d3ee', '#6366f1'] },
  { x: 552, y: 232, r: 46, c: ['#fde2ff', '#e879f9', '#8b5cf6'] },
  { x: 590, y: 470, r: 16, c: ['#fde68a', '#fbbf24'] },
  { x: 60, y: 560, r: 14, c: ['#fde2ff', '#e879f9'] },
  { x: 520, y: 120, r: 12, c: ['#a7f3ff', '#22d3ee'] },
].forEach((s, i) => {
  S({ id: `bg-star${i}`, points: gem(s.x, s.y, s.r), smooth: false, z: 0,
    fill: L(P(s.x - s.r, s.y - s.r), P(s.x + s.r, s.y + s.r), s.c.map((c, j) => [j / (s.c.length - 1), c])) });
  S({ id: `bg-star-line${i}`, points: gem(s.x, s.y, s.r), smooth: false, z: 1, fill: null,
    stroke: 'rgba(255,255,255,0.85)', strokeWidth: 1.5 });
});
S({ id: 'spark-a', points: spark(150, 430, 22), smooth: false, z: 1, fill: '#fde68a', alpha: 0.9 });
S({ id: 'spark-b', points: spark(500, 600, 18), smooth: false, z: 1, fill: '#e9d5ff', alpha: 0.9 });

// ============================================================
// 图层 1：猫尾（身体后方，蓝紫渐变 + 蓬松）
// ============================================================
S({ id: 'tail', z: 2,
  points: [
    P(300, 830), P(250, 850), P(190, 880), P(140, 930), P(118, 995),
    P(130, 1060), P(180, 1100), P(250, 1105), P(300, 1075), P(320, 1020),
    P(300, 985), P(255, 1000), P(230, 1035), P(205, 1015), P(215, 975),
    P(255, 935), P(315, 910), P(360, 880),
  ],
  fill: hairGrad(P(120, 1090), P(360, 850)),
});
S({ id: 'tail-tip', z: 3, points: [P(118, 995), P(130, 1060), P(180, 1100), P(250, 1105), P(300, 1075), P(255, 1035), P(190, 1045)],
  fill: '#f0a6f7', fillAlpha: 0.55 });

// ============================================================
// 图层 2：后发主体（大面积蓝紫渐变 + 波浪发梢）
// ============================================================
const backHair = [
  P(320, 95), P(388, 106), P(446, 146), P(486, 206), P(512, 286), P(532, 380),
  P(540, 470), P(520, 550), P(542, 632), P(496, 606), P(458, 668), P(418, 620),
  P(378, 682), P(320, 636), P(262, 682), P(222, 620), P(182, 668), P(144, 606),
  P(160, 540), P(136, 464), P(146, 372), P(178, 278), P(228, 186), P(272, 120),
];
S({ id: 'hair-back', points: backHair, z: 4, fill: hairGrad(P(320, 90), P(320, 700)) });
// 后发暗部（clip 在头发轮廓内，靠下靠外做赛璐璐阴影）
S({ id: 'hair-back-shade', points: [P(0, 470), P(640, 470), P(640, 720), P(0, 720)], smooth: false,
  z: 5, fill: '#3b2a86', fillAlpha: 0.28, clipTo: 'hair-back' });
S({ id: 'hair-back-shade2', points: [P(0, 0), P(150, 0), P(120, 700), P(0, 700)], smooth: false,
  z: 5, fill: '#4338ca', fillAlpha: 0.25, clipTo: 'hair-back' });
// 后发高光带（clip）
S({ id: 'hair-back-light', points: [P(450, 180), P(520, 300), P(545, 520), P(510, 620), P(480, 560), P(470, 340)],
  z: 6, fill: '#ffffff', fillAlpha: 0.22, clipTo: 'hair-back' });

// 两侧大波浪卷发束（参考图标志性的蓬松 S 形卷，用粗渐变描边 + 内阴影）
const waveL = [P(232,150), P(178,214), P(128,300), P(96,392), P(112,486), P(160,556), P(132,632), P(84,690), P(104,742), P(168,726)];
const waveR = [P(408,150), P(462,214), P(512,300), P(544,392), P(528,486), P(480,556), P(508,632), P(556,690), P(536,742), P(472,726)];
for (const [key, pts, gx] of [['l', waveL, 90], ['r', waveR, 550]]) {
  S({ id: `wave-${key}`, points: pts, smooth: 'catmull', close: false, z: 7, fill: null,
    stroke: hairGrad(P(gx, 150), P(gx, 760)), strokeWidth: 46 });
  // 卷发内侧阴影（细描边，沿内缘）
  S({ id: `wave-shade-${key}`, points: pts.map(p => P(p.x + (key === 'l' ? 14 : -14), p.y + 6)),
    smooth: 'catmull', close: false, z: 8, fill: null, stroke: '#5b21b6', strokeWidth: 12, alpha: 0.35 });
  // 高光丝
  S({ id: `wave-hl-${key}`, points: pts.map(p => P(p.x + (key === 'l' ? -12 : 12), p.y - 4)),
    smooth: 'catmull', close: false, z: 8, fill: null, stroke: '#ffffff', strokeWidth: 4, alpha: 0.35 });
}

// ============================================================
// 图层 3：腿 / 袜 / 鞋（交叉站姿）
// ============================================================
// 左腿（画面左，直立）
S({ id: 'leg-l', z: 10, points: [P(268, 600), P(330, 600), P(322, 760), P(300, 900), P(292, 1010), P(250, 1005), P(258, 880), P(250, 760)],
  fill: skinGrad(P(250, 620), P(320, 1000)) });
// 右腿（画面右，抬起屈膝）
S({ id: 'leg-r', z: 10, points: [P(340, 610), P(400, 620), P(420, 740), P(452, 840), P(430, 940), P(388, 930), P(388, 830), P(360, 740)],
  fill: skinGrad(P(350, 620), P(450, 930)) });
// 大腿阴影（clip）
S({ id: 'leg-shade', points: [P(240, 600), P(420, 600), P(420, 700), P(240, 700)], smooth: false, z: 11,
  fill: '#e8a79f', fillAlpha: 0.35, clipTo: 'leg-l' });

// 袜：左（堆堆袜带褶皱）
S({ id: 'sock-l', z: 12, points: [
  P(246, 900), P(300, 902), P(305, 950), P(292, 968), P(308, 986), P(296, 1004),
  P(306, 1022), P(294, 1040), P(302, 1060), P(250, 1062), P(248, 1030), P(258, 1000),
  P(246, 968), P(256, 936),
] , fill: L(P(245, 900), P(305, 1060), [[0, '#ffffff'], [1, '#dcd6f7']]) });
// 袜：右
S({ id: 'sock-r', z: 12, points: [
  P(388, 850), P(438, 858), P(446, 910), P(432, 930), P(448, 950), P(434, 970),
  P(446, 990), P(430, 1010), P(392, 1006), P(388, 970), P(398, 940), P(386, 910),
] , fill: L(P(388, 850), P(448, 1010), [[0, '#ffffff'], [1, '#dcd6f7']]) });
// 袜褶皱线
[[262, 968, 296, 966], [258, 1004, 300, 1002], [252, 1040, 298, 1038], [392, 930, 438, 932], [390, 970, 440, 970]].forEach((q, i) =>
  S({ id: `sockfold${i}`, points: [P(q[0], q[1]), P(q[2], q[3])], smooth: 'catmull', close: false, z: 13, fill: null, stroke: '#b9b0e0', strokeWidth: 2 }));

// 鞋：厚底玛丽珍（深蓝紫 + 彩虹鞋底）
S({ id: 'shoe-l', z: 14, points: [P(244, 1058), P(304, 1058), P(318, 1100), P(326, 1124), P(300, 1136), P(232, 1134), P(226, 1108)],
  fill: cloakGrad(P(240, 1060), P(320, 1136)) });
S({ id: 'shoe-r', z: 14, points: [P(386, 1004), P(444, 1008), P(460, 1050), P(452, 1078), P(418, 1082), P(378, 1060)],
  fill: cloakGrad(P(380, 1004), P(460, 1082)) });
S({ id: 'sole-l', z: 15, points: [P(226, 1108), P(326, 1124), P(300, 1136), P(232, 1134)],
  fill: L(P(230, 1120), P(320, 1134), [[0, '#60a5fa'], [0.35, '#a78bfa'], [0.7, '#f472b6'], [1, '#fbbf24']]) });
S({ id: 'sole-r', z: 15, points: [P(452, 1078), P(418, 1082), P(378, 1060), P(400, 1074)],
  fill: L(P(380, 1070), P(455, 1078), [[0, '#60a5fa'], [0.5, '#a78bfa'], [1, '#f472b6']]) });
// 鞋带扣
S({ id: 'buckle-l', points: gem(280, 1092, 8), smooth: false, z: 16, fill: '#fcd34d' });

// ============================================================
// 图层 4：斗篷后摆（躯干后方，深蓝紫，向两侧展开）
// ============================================================
S({ id: 'cloak-back', z: 18, points: [
  P(252, 300), P(388, 300), P(430, 360), P(452, 480), P(468, 620), P(482, 740),
  P(432, 716), P(408, 762), P(378, 720), P(350, 772), P(320, 724), P(290, 772),
  P(262, 720), P(232, 762), P(200, 716), P(158, 740), P(174, 620), P(190, 480), P(212, 360),
], fill: cloakGrad(P(250, 320), P(480, 760)) });
S({ id: 'cloak-back-shade', points: [P(0, 560), P(640, 560), P(640, 900), P(0, 900)], smooth: false, z: 19,
  fill: '#0f0d2e', fillAlpha: 0.3, clipTo: 'cloak-back' });

// ============================================================
// 图层 5：躯干（脖 / 上身 / 露腰）
// ============================================================
S({ id: 'neck', z: 20, points: [P(292, 258), P(348, 258), P(352, 312), P(288, 312)], smooth: false,
  fill: skinGrad(P(290, 258), P(350, 312)) });
S({ id: 'neck-shade', points: [P(288, 258), P(352, 258), P(352, 282), P(288, 282)], smooth: false, z: 21,
  fill: '#e8a79f', fillAlpha: 0.5, clipTo: 'neck' });
// 露腰（腹部）
S({ id: 'waist', z: 20, points: [P(268, 440), P(392, 440), P(386, 500), P(274, 500)],
  fill: skinGrad(P(270, 440), P(390, 500)) });
S({ id: 'navel', points: gem(330, 470, 4), smooth: false, z: 21, fill: '#e0a99f', fillAlpha: 0.7 });

// ============================================================
// 图层 6：裙子（深蓝底 + 白色荷叶边 + 褶皱）
// ============================================================
S({ id: 'skirt', z: 22, points: [
  P(266, 486), P(394, 486), P(430, 560), P(452, 624), P(400, 640), P(360, 610),
  P(320, 646), P(280, 610), P(240, 640), P(198, 624), P(220, 560),
], fill: L(P(240, 486), P(440, 640), [[0, '#3b3a8c'], [0.5, '#4c3a9e'], [1, '#241f5c']]) });
S({ id: 'skirt-shade', points: [P(0, 580), P(640, 580), P(640, 700), P(0, 700)], smooth: false, z: 23,
  fill: '#16123f', fillAlpha: 0.3, clipTo: 'skirt' });
// 白色荷叶边（波浪，精确不规则填充）
const frill = [];
for (let i = 0; i <= 20; i++) {
  const x = 196 + (456 - 196) * (i / 20);
  const y = 620 + (i % 2 ? 22 : 0) + Math.sin(i / 20 * Math.PI) * 14;
  frill.push(P(x, y));
}
frill.push(P(456, 588), P(196, 588));
S({ id: 'frill', points: frill, smooth: 'catmull', z: 24,
  fill: L(P(200, 588), P(450, 640), [[0, '#ffffff'], [1, '#e9dfff']]) });
// 裙摆星星装饰
[[250, 600, 12, '#fcd34d'], [412, 606, 14, '#e9d5ff'], [330, 628, 9, '#f0abfc']].forEach((g, i) =>
  S({ id: `skirt-gem${i}`, points: gem(g[0], g[1], g[2]), smooth: false, z: 25, fill: g[3] }));

// ============================================================
// 图层 7：衬衫 / 领结 / 胸饰 / 腰链
// ============================================================
// 白色衬衫（V 领）
S({ id: 'shirt', z: 26, points: [
  P(262, 300), P(320, 330), P(398, 300), P(420, 360), P(404, 452), P(268, 452), P(250, 360),
], fill: L(P(260, 300), P(420, 452), [[0, '#ffffff'], [1, '#e6e0f7']]) });
// 深色领口内衬
S({ id: 'collar-inner', z: 27, points: [P(292, 282), P(320, 330), P(348, 282), P(360, 300), P(320, 356), P(280, 300)],
  fill: '#241f5c' });
// 蓝色领结
S({ id: 'bow', z: 28, points: [P(320, 344), P(288, 330), P(286, 360), P(320, 350), P(354, 360), P(352, 330)],
  fill: L(P(286, 330), P(354, 360), [[0, '#60a5fa'], [1, '#6366f1']]), stroke: '#4338ca', strokeWidth: 1.5 });
S({ id: 'bow-knot', points: gem(320, 348, 8), smooth: false, z: 29, fill: '#a78bfa' });
// 胸前大星星（紫粉渐变宝石）+ 小星星
S({ id: 'chest-gem', points: gem(320, 400, 30), smooth: false, z: 29,
  fill: L(P(290, 370), P(350, 430), [[0, '#a78bfa'], [0.5, '#e879f9'], [1, '#fde68a']]),
  stroke: '#ffffff', strokeWidth: 2 });
S({ id: 'chest-gem-core', points: gem(320, 400, 13), smooth: false, z: 30, fill: '#fde68a', fillAlpha: 0.9 });
[[286, 392, 8], [356, 390, 7], [320, 440, 6]].forEach((g, i) =>
  S({ id: `chest-small${i}`, points: gem(g[0], g[1], g[2]), smooth: false, z: 30, fill: '#fcd34d' }));
// 腰链（金色，垂坠）
S({ id: 'waist-chain', points: [P(268, 452), P(300, 470), P(330, 456), P(360, 470), P(392, 452)],
  smooth: 'catmull', close: false, z: 30, fill: null, stroke: '#fcd34d', strokeWidth: 2.5 });
S({ id: 'waist-chain2', points: [P(300, 470), P(310, 500), P(330, 512), P(352, 498), P(360, 470)],
  smooth: 'catmull', close: false, z: 30, fill: null, stroke: '#fbbf24', strokeWidth: 2 });
S({ id: 'waist-gem', points: gem(330, 512, 11), smooth: false, z: 31, fill: '#e879f9' });

// ============================================================
// 图层 8：斗篷前襟（左右两片，深蓝紫 + 金边 + 星星）
// ============================================================
S({ id: 'cloak-front-l', z: 32, points: [
  P(248, 300), P(286, 328), P(256, 430), P(228, 520), P(196, 600), P(176, 656),
  P(210, 606), P(244, 500), P(264, 380),
], fill: cloakGrad(P(250, 300), P(190, 656)), stroke: '#c4b5fd', strokeWidth: 1.5 });
S({ id: 'cloak-front-r', z: 32, points: [
  P(392, 300), P(354, 328), P(384, 430), P(412, 520), P(444, 600), P(464, 656),
  P(430, 606), P(396, 500), P(376, 380),
], fill: cloakGrad(P(390, 300), P(450, 656)), stroke: '#c4b5fd', strokeWidth: 1.5 });
// 前襟星星
[[214, 540, 11], [440, 548, 12], [188, 632, 9], [452, 640, 10]].forEach((g, i) =>
  S({ id: `cloak-gem${i}`, points: gem(g[0], g[1], g[2]), smooth: false, z: 33,
    fill: L(P(g[0] - g[2], g[1] - g[2]), P(g[0] + g[2], g[1] + g[2]), [[0, '#fde68a'], [1, '#fbbf24']]) }));

// ============================================================
// 图层 9：手臂 / 蓬袖 / 手（左手比 V 在脸旁，右手张开）
// ============================================================
// 右手（画面右）张开
S({ id: 'arm-r', z: 34, points: [P(398, 330), P(440, 350), P(500, 400), P(556, 430), P(548, 452), P(480, 440), P(420, 400), P(386, 372)],
  fill: skinGrad(P(390, 330), P(556, 452)) });
// 手指（张开的三指）
[[556, 430, 590, 408], [552, 440, 592, 436], [548, 450, 584, 466]].forEach((f, i) =>
  S({ id: `finger-r${i}`, points: [P(f[0], f[1]), P(f[2], f[3])], close: false, z: 35, fill: null, stroke: '#f7c6bb', strokeWidth: 7 }));
// 右手蓬袖
S({ id: 'sleeve-r', z: 36, points: [P(390, 320), P(440, 330), P(470, 380), P(452, 420), P(420, 400), P(400, 430), P(378, 380)],
  fill: L(P(390, 320), P(470, 420), [[0, '#ffffff'], [1, '#ddd6fe']]), stroke: '#c4b5fd', strokeWidth: 1.5 });
// 左手（画面左）抬到脸旁比 V —— 置于前发之上，避免被头发盖住
S({ id: 'arm-l', z: 52, points: [P(262, 330), P(220, 350), P(200, 306), P(232, 272), P(266, 290), P(276, 320)],
  fill: skinGrad(P(200, 272), P(276, 350)) });
// V 手势（两根手指）
S({ id: 'v1', points: [P(232, 272), P(216, 228)], close: false, z: 53, fill: null, stroke: '#fbd0c2', strokeWidth: 9 });
S({ id: 'v2', points: [P(244, 276), P(244, 232)], close: false, z: 53, fill: null, stroke: '#fbd0c2', strokeWidth: 9 });
// 左手蓬袖
S({ id: 'sleeve-l', z: 51, points: [P(268, 318), P(222, 332), P(196, 304), P(220, 264), P(260, 270), P(284, 302)],
  fill: L(P(200, 264), P(284, 332), [[0, '#ffffff'], [1, '#ddd6fe']]), stroke: '#c4b5fd', strokeWidth: 1.5 });

// ============================================================
// 图层 10：脸 / 耳 / 异色瞳 / 表情
// ============================================================
S({ id: 'face', z: 40, points: [
  P(320, 122), P(378, 130), P(408, 168), P(410, 224), P(392, 274), P(356, 304),
  P(320, 314), P(284, 304), P(248, 274), P(230, 224), P(232, 168), P(262, 130),
], fill: skinGrad(P(240, 130), P(400, 310)) });
// 耳
S({ id: 'ear-l', points: ellipse(246, 226, 14, 20), smooth: 'catmull', z: 40, fill: '#ffddca' });
// 面部阴影（下颚）
S({ id: 'face-shade', points: [P(238, 250), P(402, 250), P(390, 300), P(250, 300)], smooth: false, z: 41,
  fill: '#f4b8ae', fillAlpha: 0.4, clipTo: 'face' });

// —— 眼睛（左红右金异色瞳）——
const eye = (cx, cy, iris) => {
  // 眼白
  S({ id: `eye-w-${cx}`, z: 42, points: ellipse(cx, cy, 28, 19), smooth: 'catmull', fill: '#ffffff' });
  // 虹膜（径向渐变）
  S({ id: `eye-i-${cx}`, z: 43, points: ellipse(cx, cy + 2, 18, 18), smooth: 'catmull',
    fill: R(P(cx, cy + 5), 2, 19, [[0, '#ffffff'], [0.18, iris[0]], [0.72, iris[1]], [1, iris[2]]]) });
  // 瞳孔
  S({ id: `eye-p-${cx}`, points: ellipse(cx, cy + 3, 7, 9), smooth: 'catmull', z: 44, fill: '#2a1b3d' });
  // 高光
  S({ id: `eye-h-${cx}`, points: ellipse(cx - 6, cy - 6, 5, 5), smooth: 'catmull', z: 45, fill: '#ffffff' });
  S({ id: `eye-h2-${cx}`, points: ellipse(cx + 7, cy + 6, 2.5, 2.5), smooth: 'catmull', z: 45, fill: '#ffffff', fillAlpha: 0.8 });
  // 上睫毛（粗弧线）
  S({ id: `eye-lash-${cx}`, points: [P(cx - 30, cy - 2), P(cx - 14, cy - 19), P(cx + 14, cy - 19), P(cx + 30, cy - 2)],
    smooth: 'catmull', close: false, z: 46, fill: null, stroke: '#3b2a5a', strokeWidth: 5 });
  // 眉毛
  S({ id: `brow-${cx}`, points: [P(cx - 22, cy - 30), P(cx, cy - 36), P(cx + 22, cy - 30)],
    smooth: 'catmull', close: false, z: 42, fill: null, stroke: '#7c5bbf', strokeWidth: 3 });
};
eye(284, 228, ['#ffd1dc', '#f43f5e', '#9f1239']); // 左眼红
eye(358, 224, ['#fef3c7', '#f59e0b', '#b45309']); // 右眼金
// 腮红
S({ id: 'blush-l', points: ellipse(262, 258, 20, 10), smooth: 'catmull', z: 41, fill: '#f9a8d4', fillAlpha: 0.45, clipTo: 'face' });
S({ id: 'blush-r', points: ellipse(380, 254, 20, 10), smooth: 'catmull', z: 41, fill: '#f9a8d4', fillAlpha: 0.45, clipTo: 'face' });
// 嘴（微笑）
S({ id: 'mouth', points: [P(310, 280), P(320, 286), P(332, 280)], smooth: 'catmull', close: false, z: 47, fill: null, stroke: '#c2556f', strokeWidth: 2.5 });

// ============================================================
// 图层 11：刘海（遮额头、部分遮左眼）+ 前发
// ============================================================
S({ id: 'bangs', z: 50, points: [
  P(320, 96), P(372, 108), P(404, 150), P(398, 196), P(384, 170), P(366, 200),
  P(352, 150), P(330, 210), P(316, 160), P(296, 220), P(280, 162), P(258, 196),
  P(244, 150), P(238, 180), P(228, 140), P(252, 104),
], fill: hairGrad(P(240, 100), P(400, 220)) });
S({ id: 'bangs-shade', points: [P(220, 150), P(410, 150), P(410, 230), P(220, 230)], smooth: false, z: 51,
  fill: '#4338ca', fillAlpha: 0.18, clipTo: 'bangs' });
// 一缕遮眼的长刘海
S({ id: 'bangs-lock', z: 52, points: [P(300, 150), P(288, 220), P(278, 260), P(268, 236), P(278, 190), P(282, 150)],
  fill: hairGrad(P(282, 150), P(272, 260)) });
// 两侧前发长束
S({ id: 'side-hair-l', z: 49, points: [P(248, 150), P(210, 200), P(190, 300), P(205, 420), P(178, 500), P(214, 470), P(232, 380), P(262, 260), P(272, 180)],
  fill: hairGrad(P(250, 150), P(190, 500)) });
S({ id: 'side-hair-r', z: 49, points: [P(396, 150), P(434, 200), P(452, 300), P(438, 420), P(466, 500), P(428, 470), P(410, 380), P(382, 260), P(372, 180)],
  fill: hairGrad(P(396, 150), P(460, 500)) });

// ============================================================
// 图层 12：猫耳（尖角，紫带粉内耳）
// ============================================================
const ear = (id, outer, inner) => {
  S({ id: `${id}-o`, points: outer, smooth: false, z: 54, fill: L(P(180, 40), P(460, 140), [[0, '#8b5cf6'], [0.5, '#a855f7'], [1, '#7c3aed']]) });
  S({ id: `${id}-i`, points: inner, smooth: false, z: 55, fill: L(P(200, 60), P(280, 130), [[0, '#fbcfe8'], [1, '#f472b6']]) });
};
ear('ear-l', [P(238, 132), P(198, 46), P(292, 108)], [P(242, 118), P(218, 70), P(274, 106)]);
ear('ear-r', [P(352, 108), P(438, 40), P(402, 132)], [P(368, 106), P(420, 66), P(396, 118)]);
// 呆毛（小卷）
S({ id: 'ahoge', points: [P(320, 100), P(322, 62), P(342, 48), P(352, 62), P(336, 66), P(330, 90)],
  smooth: 'catmull', close: false, z: 54, fill: null, stroke: '#8b5cf6', strokeWidth: 5 });

// ============================================================
// 图层 13：发饰（星星发夹 + 小钻）
// ============================================================
S({ id: 'hairclip', points: gem(408, 156, 20), smooth: false, z: 56,
  fill: L(P(388, 136), P(428, 176), [[0, '#a7f3ff'], [0.5, '#e879f9'], [1, '#fde68a']]), stroke: '#ffffff', strokeWidth: 2 });
S({ id: 'hairclip-core', points: gem(408, 156, 8), smooth: false, z: 57, fill: '#ffffff' });

// ============================================================
// 图层 14：前景飘发（开放路径描边，增加动感）+ 十字闪光
// ============================================================
[
  [P(206, 330), P(160, 400), P(150, 500), P(190, 580)],
  [P(440, 320), P(500, 400), P(510, 500), P(470, 580)],
  [P(214, 430), P(180, 520), P(200, 620), P(160, 700)],
  [P(438, 430), P(480, 520), P(452, 620), P(496, 700)],
].forEach((pts, i) => S({ id: `flyhair${i}`, points: pts, smooth: 'catmull', close: false, z: 58,
  fill: null, stroke: i % 2 ? '#c084fc' : '#8b5cf6', strokeWidth: 3, alpha: 0.7 }));
[[120, 640, 16, '#fde68a'], [520, 660, 14, '#e9d5ff'], [300, 60, 12, '#fde2ff']].forEach((g, i) =>
  S({ id: `spark-f${i}`, points: spark(g[0], g[1], g[2]), smooth: false, z: 59, fill: g[3], alpha: 0.9 }));

// ============================================================
// 渲染
// ============================================================
await e.renderPNG('out/展示-猫耳少女复刻.png', { antialias: 'ssaa', ssaaFactor: 2 });
console.log(`完成：${e.doc.shapes.length} 个形状 → out/展示-猫耳少女复刻.png`);

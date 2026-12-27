# A4 素描引擎 · a4-sketch-engine

> 面向 AI Agent 的 Node.js 画板引擎：上万可编辑矢量形状、多模式笔触、块填色、渐变与剪切，以及画布编号管理 + JSON 命令 DSL + CLI + MCP 三大调用入口。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-%E2%89%A518-brightgreen.svg)](package.json)
[![Version](https://img.shields.io/badge/version-0.6.2--beta-orange.svg)](package.json)

运行环境：Node 18+（实测 v24）、ESM，核心依赖仅 `@napi-rs/canvas`（MCP 入口额外依赖 `@modelcontextprotocol/sdk` + `zod`）。

<p align="center">
  <img src="assets/vectorize-a.jpg" width="32%" alt="a4-sketch-engine 矢量化复刻 蓝发少女">
  <img src="assets/vectorize-b.jpg" width="32%" alt="a4-sketch-engine 矢量化复刻 猫耳少女">
  <img src="assets/vectorize-c.jpg" width="32%" alt="a4-sketch-engine 矢量化复刻 电车场景">
</p>

## 特性

- **位图矢量化 v12**：任意 JPG/PNG → 上万可编辑形状（每色一条路径），像素级共享边界平铺，几何误差为零；512 色实测 MAE 1.33~2.00，NDJSON 路径用相对 `h/v` 紧凑编码，体积较 v11 再降 52%~58%。
- **7 种笔触渲染模式**：`segment` / `spline` / `pi` / `stamp` / `ribbon` / `chain` / `sketchy`，从平滑线稿到点描、排刷、铅笔毛感。
- **块填色**：`band` / `hull` / `bbox` 三种几何，支持编号批量改色、去线、还原、删除与单块逐步撤销。
- **精确形状系统**：`shapes` 图层支持闭合路径填充、线性/径向渐变、`clipTo` 剪切、按 `z` 叠放、嵌套孔洞（evenodd）。
- **游戏级抗锯齿**：FXAA 后处理 + SSAA 超采样（可组合 `ssaa+fxaa`）。
- **SVG 导入与编辑**：零第三方依赖的 SVG 解析器（`path/rect/circle/ellipse/line/polyline/polygon`、渐变、`<g>` 变换、`<clipPath>`、`<use>`），以及按索引批量编辑形状。
- **AI Agent 友好**：画布编号持久化、JSON 命令 DSL 错误自纠错（错误带 `code/message/hint` 与可用资源清单）、CLI 输出单行 JSON、MCP 服务端返回可被模型「看到」的图片内容块。
- **高分辨率导出**：`scale` / `dpi` / `tileHeight` 流式分块导出；可选 headless 浏览器 WebGL2 GPU 渲染（失败自动回退 CPU）。

---

## 安装

```bash
git clone https://github.com/su2569/a4-sketch-engine.git
cd a4-sketch-engine
npm i
```

作为库引入：

```js
import { SketchEngine } from 'a4-sketch-engine';
```

命令行（`npm link` 后全局可用 `a4-sketch`，或直接 `node cli.js`）：

```bash
npm link
a4-sketch help
```

---

## 快速开始

### 1) 作为库画一张图

```js
import { SketchEngine } from 'a4-sketch-engine';

const engine = new SketchEngine(300);                 // A4 纵向 300 DPI

engine.addStroke({
  id: 's1', shape: 'cubic',
  points: [{ x: 400, y: 800 }, { x: 900, y: 700 }, { x: 1500, y: 900 }, { x: 2000, y: 800 }],
  width: [10, 2], alpha: [1, 0.3], color: '#1a3a5c',
});
engine.autoDetectBlocks(30);                          // 自动分块 B1/B2…
engine.fillBlock('B1', '#dbeafe', 0.4, 'hull');
engine.addEraser({ from: { x: 1000, y: 1000 }, to: { x: 1400, y: 1000 }, radius: 40 });

await engine.renderPNG('out/demo.png');
await engine.save('out/demo.json');                   // 可 loadJSON 回放
```

### 2) 作为 CLI 批量执行

```bash
node cli.js new --paper A4 --dpi 72 --alias 草图-1      # stdout 永远输出单个 JSON
node cli.js run batch.json [--home ./canvases]          # batch: {"canvas":"cv_x","ops":[...]}，支持 --stdin
node cli.js render --canvas 草图-1 --antialias ssaa
node cli.js query --canvas 草图-1                       # 编号或别名均可
node cli.js vectorize D:/a.png --canvas 草图甲 --colors 512 --render --out out/a.png
node cli.js svg logo.svg --canvas 草图-1 --fit resize --replace --render
node cli.js edit --canvas 草图-1 --edits-file edits.json --render
node cli.js list / alias --canvas X --name Y / delete --canvas X / help
# 退出码：0 成功 / 1 业务错误 / 2 用法错误
```

### 3) 作为 MCP Server 接入 AI Agent

```bash
node mcp-server.js --home ./canvases
# MCP 客户端配置示例：
# { "command": "node", "args": ["/abs/path/mcp-server.js", "--home", "/abs/path/canvases"] }
```

| 工具 | 说明 |
|---|---|
| `canvas_new` / `canvas_list` / `canvas_delete` / `canvas_alias` | 画布生命周期，`canvas_new` 返回编号 |
| `canvas_draw` | 一次执行一批 DSL 操作并自动持久化；失败返回 `isError` + hint + 逐操作明细 |
| `canvas_render` | 渲染并**返回 MCP image 内容块**（预览等比缩小省 token，全尺寸 PNG 落盘）——AI 画完能「看到」自己的图 |
| `canvas_query` | 画布全量状态：元信息 + 笔迹/块/线框/形状编号清单 |
| `canvas_vectorize` | 位图矢量化：把 JPG/PNG 转成上万可编辑形状并灌入画布 |
| `canvas_svg` | 导入 SVG（文件或字符串）为可编辑形状，返回形状数与 warnings |
| `canvas_edit` | 按索引编辑形状：插入 / 删除 / 替换 / 调整叠放顺序 |
| `canvas_sequence` | 按顺序执行多个画布工具调用（脚本化），支持 `${步骤名.字段}` 引用前面步骤结果；遇错即停（`stopOnError` 默认 true），最多 50 步，禁止递归 |

`canvas_draw` + `canvas_render` 构成 AI 自纠错闭环：画 → 看 → 依据 query 的编号清单改。

---

## 核心能力

### 笔触渲染模式（`stroke.mode` 或 `new SketchEngine(dpi, {mode})`）

| mode | 做法 | 观感 | 适用 |
|---|---|---|---|
| `segment` | 按参数 t 等分，逐段 `stroke()` + round 帽 | 段数少时可见圆帽鼓点 | 保持与原文档一致 |
| `spline` | 同 segment，但按弧长等分 | 急弯处段长不再突变 | 曲线急弯多的稿子 |
| `pi` | 沿弧长每 `spacing` 像素画实心圆，全并到同一 `Path2D` 一次 fill | 点描质感，spacing 1~2px 接近连续线 | 点描、虚线笔触、做旧 |
| `stamp` | 沿弧长贴椭圆笔刷，`brush:{elong,angle}` 控制扁头与角度 | 有方向的笔刷痕 | 马克笔、扁头笔、排刷 |
| `ribbon` | 中心线按法向偏移成变宽闭合多边形，`alpha` 有渐变时纵向切片填充 | 最平滑，无接缝无鼓点 | 干净线稿（推荐） |
| `chain` | 变宽主体 + 两端半圆帽合成单一闭合轮廓后一次 fill | 保留圆头手感又无叠加鼓点 | 手绘感 + 平滑折中 |
| `sketchy` | 多遍抖动重绘（`passes`、`jitter`、`seed`） | 铅笔线稿的毛感 | 速写、草稿质感 |

关键参数：`spacing`、`slices`、`brush`、`passes`/`jitter`/`seed`。`pi`/`chain`/`ribbon` 都靠「同一次 `fill()` 里重叠子路径不叠加 alpha」消除接缝。

### 块填色（`fillBlock(blockId, color, alpha, mode, opts)`）

| mode | 几何 | 说明 |
|---|---|---|
| `band` | 沿笔迹轮廓的粗化包围带 | 贴线描边，填不到笔迹之间的空隙 |
| `hull` | 块内全部采样点的凸包（Andrew monotone chain） | 能覆盖线条围出的区域 |
| `bbox` | 块包围盒矩形 | 最粗暴，块之间可能重叠 |

`opts.pad`：填色轮廓相对中心线的外扩像素，负值内缩。`hull` 默认 `pad = 0`，填色严格止于线条中心线。

### 按编号处理线条

```js
engine.listIds();                                  // {strokes:[...], blocks:['B1(s1,s2)'], overlays:[...]}
engine.recolorStrokes(['s1','s3'], '#2563eb');     // 多条一起换色；传块编号自动展开为块内全部线
engine.hideStrokes(['s2']);                        // 换成纸白 = "去线"，位置与层序保留
engine.restoreStrokes(['s2']);                     // 还原原色（内部记 origColor）
engine.removeStrokes('s4');                        // 真删除，可 undo
```

### 透明线框图层（`doc.overlays`）

渲染在纸面/色块/线稿/橡皮**全部之上**，不受橡皮影响：

```js
engine.addOverlay({ id:'plan-A', blockId:'B1', outline:'hull', color:'#ef4444', alpha:0.55, width:7, dash:[26,16] });
engine.addOverlay({ id:'plan-B', points:[...], shape:'free' });
engine.addOverlay({ id:'plan-C', strokeIds:['r3'], outline:'bbox', fill:true });
engine.removeOverlay('plan-A');  engine.clearOverlays();
```

### 填色撤销

```js
engine.fillBlock('B1', '#ef4444', 0.9, 'hull');   // 默认进撤销栈
engine.undo();                                     // 回退填色（含颜色/透明度/模式/pad）
engine.undoFill('B1');                             // 只回退这一块的上一次填色
engine.clearFills();                               // 清掉全部填色，可 undo
engine.fillBlock('B1', c, a, 'hull', {history:false}); // 关掉入栈
```

每块另有 `fillTrail`（封顶 12 步）支撑 `undoFill` 的单块逐步回退。

### 新建画布与底色

```js
new SketchEngine(300)                                            // A4 纵向 300dpi
new SketchEngine({ width: 800, height: 600 })                    // 像素尺寸
new SketchEngine({ width: 210, height: 297, unit: 'mm' })        // 物理尺寸
new SketchEngine({ paper: 'A5', dpi: 150, landscape: true })     // 纸型/横竖
new SketchEngine({ width: 800, height: 600, background: '#ffffff80' }) // 底色，8 位 hex 含 alpha

engine.newCanvas({...})   // 新建画布：换尺寸并清空文档/撤销栈
engine.resize({...})      // 换尺寸：保留文档内容
engine.setBackground('#00000000')  // 换底色
```

纸型：`A3 / A4 / A5 / A6 / letter`；单位：`px / mm / cm / in / pt`；`px = v / 25.4 * dpi`。底色接受 `#RGB`、`#RGBA`、`#RRGGBB`、`#RRGGBBAA`、`transparent`、`rgb()/rgba()`；透明底导出 PNG 时保留 alpha 通道。`loadJSON` 会按 `meta` 恢复画布尺寸与底色。

### 图片插入（`addImage`）

```js
engine.addImage({
  path: '/abs/pic.png',            // 必填：绝对路径
  center: { x: 300, y: 200 },
  leftTop: { x: 200, y: 150 },
  rightBottom: { x: 400, y: 250 },
  layer: 'paper',                  // paper(默认) / ink(可被橡皮擦) / top
  alpha: 1, rotation: 0,
});
engine.listImages(); engine.removeImage(id); engine.clearImages();
```

- 格式判定以文件头魔数为准，不看后缀（QQ/微信常把 JPG 存成 `.png`）。
- 未知格式自动调用本地 `ffmpeg` 转 PNG 兜底（缓存 `os.tmpdir()/a4-sketch-engine-cache/`，按内容哈希去重）。
- 带 alpha 的 PNG 透明区透出下层内容；`layer:'ink'` 的图片可被橡皮擦成透明。

### 精确形状 / 渐变 / 剪切图层（`shapes`）

```js
e.addShape({
  id: 'skirt',
  points: [{x:340,y:880},{x:560,y:880},{x:680,y:1120}],   // 也可直接给 d 路径
  smooth: 'catmull',        // false | 'catmull'(默认) | 'quad'
  tension: 1,
  holes: [[/* 内孔顶点，evenodd 挖空 */]],
  fill: '#db2777', fillAlpha: 1,
  stroke: '#831843', strokeWidth: 2,
  z: 5, layer: 'ink',       // z 越大越靠上；layer: ink(可被橡皮擦) | top(最上)
});
e.listShapes(); e.removeShape('skirt');
```

渐变（坐标支持 0~1 相对值）：

```js
fill: { type:'linear', from:{x:250,y:200}, to:{x:650,y:760},
        stops:[[0,'#3b82f6'],[0.5,'#6366f1'],[1,'#a855f7']] }
fill: { type:'radial', from:{x:150,y:100}, to:{x:150,y:100}, r0:0, r1:120,
        stops:[[0,'#ffff00'],[1,'#000000']] }
```

剪切与图层顺序（`clipTo` 支持 shape id 或内联 `{points, smooth}`）：

```js
e.addShape({ id:'shine', points:[/* 全屏矩形 */], fill:'#fff', fillAlpha:0.5, clipTo:'body', z:9 });
```

三项能力均可随 `toJSON()/loadJSON()` 回放，与既有 stroke/block/overlay/image 系统共存。

### 抗锯齿与竹节修复

- **竹节修复（默认开）**：整条笔触合成一个 `Path2D` 一次 fill，重叠区 alpha 不叠加；`alpha` 有渐变时按纵向切片、每片内部线性渐变。实测（300DPI，48 段）接点节点 81 → 5，灰度剖面残差 RMS 15.37 → 1.26。`new SketchEngine(300, { fixBamboo: false })` 可关。
- **原生无竹节**：`_renderSegment` 在离屏画布用 round 帽画完全不透明的变宽笔迹，再用一次线性渐变遮罩（`destination-in`）施加 alpha 渐变，节点 81→0、RMS 15.37→0.28。
- **Catmull-Rom 拟合**：`fitCurve(raw, {smooth, tension, simplify})` 低通降噪 → 张力收缩 → RDP 抽稀；`shape:'cr'` 用 centripetal（α=0.5）插值。
- **FXAA**：`new SketchEngine({antialias:'fxaa'})`，亮度边缘检测 + 沿边缘方向混合。
- **SSAA**：`renderPNG(p, {antialias:'ssaa', ssaaFactor:2})`，F 倍分辨率渲染再缩小。
- 组合 `'ssaa+fxaa'`；默认 `'none'`。

### 位图矢量化 v12（`vectorizeImage`）

`vectorize.js` 是独立模块，DSL / CLI / MCP 三个入口共用同一套实现与缓存。给定任意 JPG/PNG，输出按色合并的 `addShape` 形状（每色一条 SVG 路径 + 一个填充色），渲染出来接近源图，且**每个形状都是引擎里可继续编辑的对象**。

```js
// DSL
{ op: 'vectorizeImage', path: 'D:/a.png', colors: 512, gapFill: 'blur', fit: 'resize' }

// CLI（自动建/复用画布，可顺带渲染）
node cli.js vectorize D:/a.png --canvas 草图甲 --colors 512 --render --out out/a.png

// MCP 工具：canvas_vectorize

// 独立脚本（一步出图 + MAE 统计）
node image2shapes.js D:/a.png out/a.png --colors 512 --stroke-width 0 --aa ssaa
```

参数：`path`（必填）、`colors`（2~4096，默认 512）、`median`（默认 0=关闭）、`minArea`（默认 1）、`quantCycles`（k-means 精修轮数，默认 4）、`strokeMin`（兼容保留，不生效）、`strokeWidth`（同色描边，默认 0）、`strokeUnder`（默认 false）、`layer`（默认 `ink`）、`replace`（默认 true）、`fit`（`resize` 默认 / `none`）、`gapFill`（`blur` 默认 / `dominant` / `white`）、`underlayDiv`（默认 2）、`force`、`cache`。

**六条关键设计**

1. **直方图 k-means 量化 + LUT**：5bit 颜色桶统计直方图，只对非空桶跑 k-means++（L1 分配 + 加权 mean 更新），再建 6bit LUT 逐像素映射；比全像素 k-means++ 快一个量级且保留稀有饱和色。固定种子，同输入同输出。
2. **像素级共享边界平铺**：量化索引图做 4-连通分量，沿同色像素边界走有向边环，共线压缩为整数坐标路径；相邻色块共享同一条边界，evenodd 填充严丝合缝，几何误差为零。
3. **同色合并成一条 d**：同色连通分量的所有环并成一条 `d`（evenodd 自动处理嵌套孔洞），形状数从「连通分量数（24~35 万）」降到「调色板色数（64~512）」，按面积降序绘制。
4. **中值滤波默认关闭**：过渡带像素被量化就近吸收；旧版 3×3 滤波会抹掉 1~2px 细节反而抬高 MAE。
5. **无需缝隙底图**：`gapFill:'blur'` 只是兼容兜底，纯几何验证可用 `gapFill:'white'`。
6. **紧凑路径编码（v12）**：起点绝对 `M x y`，后续拐点相对 `h dx` / `v dy`（非常规段回退 `l dx dy`）；NDJSON 体积较 v11 降 52%~58%，MAE 不变（`Path2D` 直接解析 `d`，支持 `h`/`v`）。

**实测（MAE 越低越像）**

| 测试图 | 尺寸 | 形状数（64/512 色） | MAE（64 色 / 512 色） | NDJSON 体积（512 色，v11 → v12） |
|---|---|---|---|---|
| `a.jpg`（蓝紫发猫耳少女） | 1080×1936 | 64 / 512 | **2.51 / 1.40** | 15.5MB → 7.0MB（-55%） |
| `b.webp`（电车场景） | 2520×1601 | 64 / 512 | 4.42 / 2.00 | 37.1MB → 15.7MB（-58%） |
| `c.jpg`（抱玩偶猫耳少女） | 1080×1888 | 64 / 512 | **2.10 / 1.33** | 12.5MB → 5.4MB（-57%） |
| `hand-avatar.jpg` | 1080×1080 | 32 / 32 | **0.60 / 0.60** | 5.0MB → 2.4MB（-52%，64 色） |

`minArea` 不要乱调大（实测 2 会把 MAE 抬高数倍）。缓存按 `sha1(源图内容 + 参数 + VECTOR_VERSION)` 存 NDJSON 到画布 `.vec/` 目录，同参数二次调用直接复用。

### SVG 导入与形状编辑

`svg-io.js` 是零第三方依赖的纯 JS SVG 解析器。

```js
engine.addSVG('K:/art/logo.svg');                    // 默认 fit:resize 画布改成 SVG 尺寸
engine.addSVG('<svg …>…</svg>', { fit:'none', scale:2, offset:{x:10,y:20}, layer:'top', replace:true });
```

支持 `path/rect/circle/ellipse/line/polyline/polygon`、`<g>` 继承、`transform`、线性/径向渐变、`<use>`、`<clipPath>`（转内联 `{d}` 作 `clipTo`）、内联 `style`/`<style>` 简单选择器、`viewBox` 映射；不支持的 `<text>/<image>/<foreignObject>/<mask>/<pattern>/<filter>` 等跳过并在 `warnings` 列出。返回 `{ shapes, width, height, viewBox, warnings, ids }`，整批导入只压一次历史。

按索引编辑（索引是目标图层内按 z 的绘制顺序，0 在最下）：

```js
engine.editShapes([
  { index: 2, remove: 1 },                                                  // 删除
  { index: 0, operations: [{ d:'M0 0 L20 0 L20 20 Z', fill:'#00f' }] },      // 插入 / 替换
  { from: 2, to: 0 },                                                       // 移动层序
], { layer: 'ink' });
```

先整体校验并应用到层内副本，任一失败整批不生效；成功后层内 `z` 重编号 `0..n-1`。返回 `{ count, edits: [...] }`。SVG 导出已停用，设计方案保留在 [docs/svg-design.md](docs/svg-design.md)。

### 高分辨率导出与 GPU 渲染

- `renderPNG`/`render --scale/--dpi` 控制输出尺寸；`tileHeight` 触发流式分块写出（内存只占一块），块间按 `_maxBlur() * S * F * 3` 加采样 padding。
- `gpu-renderer.js`：`findBrowser()` 定位本机 Edge/Chrome，headless + WebGL2 做 F×F 盒式降采样与可选 FXAA；失败默认回退 CPU（`fallback:false` 可关）。浏览器查找顺序：`A4_SKETCH_BROWSER` → Windows Edge/Chrome 常见路径 → Linux/macOS。

---

## 测试

```bash
npm test                  # 8 套件 316 项断言
npm run test:core         # 前 5 套件
node test-vectorize.js    # 79 项（位图矢量化 / 缓存 / DSL / CLI / image2shapes）
```

| 套件 | 断言数 | 覆盖 |
|---|---|---|
| `test.js` | 51 | 引擎主体 |
| `test-extra.js` | 43 | 新增能力 |
| `test-enhanced.js` | 19 | 无竹节 / CR 拟合 / 抗锯齿 |
| `test-shapes.js` | 14 | 精确填充 / 渐变 / 剪切图层 |
| `test-canvas.js` | 31 | 画布编号 / DSL / CLI |
| `test-mcp.js` | 21 | MCP 端到端 JSON-RPC |
| `test-svg.js` | 55 | SVG 导入 / 形状索引编辑 / DSL / CLI / 持久化 |
| `test-vectorize.js` | 79 | 位图矢量化 / 缓存 / DSL / CLI / image2shapes |
| **合计** | **316** | |

未纳入 `npm test` 的测试：`test-image.js`、`test-bamboo.js`、`test-continuity.js`、`test-bg.js`、`test-ffmpeg.js`。GPU 路径无自动化断言，需手工验证。

---

## 项目结构

```
sketch-engine.js      核心引擎（笔触/填色/形状/抗锯齿/导出/撤销栈）
vectorize.js          位图矢量化 v12（量化/平铺/紧凑编码/缓存）
svg-io.js             SVG 解析器
canvas-manager.js     画布编号注册表（持久化）
dsl.js                JSON 命令执行器（25 个 op）
cli.js                命令行入口（单行 JSON 输出）
mcp-server.js         MCP stdio 服务端（11 个工具）
gpu-renderer.js       headless 浏览器 WebGL2 渲染
index.js              包入口
image2shapes.js       独立矢量化脚本（出图 + MAE 统计）
demo.js / showcase*.js 演示与效果图生成
test*.js              各套件测试
docs/                 设计文档与交接说明
skills/a4-sketch/     给 AI Agent 用的技能说明
test-imgs/            测试图
assets/               README 展示图
```

## 参考

- 实现依据：《Node.js A4 素描引擎技术文档 v1.0》
- [skills/a4-sketch/SKILL.md](skills/a4-sketch/SKILL.md) — Agent 使用指南

### 对原技术文档的 6 处修正

1. 填色用 `destination-over` 画在填白之后不可见 → 改为离屏墨层：笔迹 → `destination-over` 底色 → `destination-out` 橡皮。
2. `new Path2D()` 需从 `@napi-rs/canvas` 导入。
3. `free` 样条少走一段 → 改为 `len` 个点走 `len-1` 段。
4. `_buildBlockPath` 沿 y 偏移在竖直段退化 → 沿法线偏移并补端头。
5. `band` 填不到笔迹空隙 → 补 `hull` / `bbox` 模式。
6. §8 示例的 `tolerance=30` 实际不会合并 s1/s2（间距 88px），需 `tolerance≈200`。

另：填色已改为入撤销栈；`hitTest` 在带轮廓之外补了凸包补判。

---

## 许可证

[MIT](LICENSE) © 2026 su2569

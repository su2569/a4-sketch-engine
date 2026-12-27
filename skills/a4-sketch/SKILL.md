---
name: a4-sketch
description: 用 a4-sketch-engine 把图片转成上万可编辑矢量形状（image2shapes/CLI/MCP）或程序化作画。当用户要求「图转矢量」「复刻图片」「上万形状绘画」「用画板引擎画图/填色/加笔触」时使用。
---

# a4-sketch 画板引擎

面向 Agent 的 Node.js 画板引擎：多模式笔触、块检测填色、SVG 形状图层、画布编号 + JSON DSL + CLI + MCP。核心能力是**把位图矢量化成可编辑 shape，渲染结果接近原图**。

项目位置：`K:\project\a4-sketch-engine`（运行 `npm i` 已装好依赖；Node 18+）。所有命令在该目录下执行。

## 一、图片复刻（首选路径）

一步出图 + MAE 统计（最像原图的默认配置）：

```bash
node image2shapes.js <源图> <输出.png> --colors 512 --stroke-width 0 --aa ssaa
```

默认即 **512 色 + 不描边 + SSAA 2x + blur 底图 + fit resize**。实测（v12 像素边界平铺 + 相对 `h`/`v` 紧凑编码，形状数=调色板色数）：
- 1080×1936 插画 → 512 色 1.40（64 色 2.51），NDJSON 7.0MB
- 2520×1601 场景 → 512 色 2.00（64 色 4.42），NDJSON 15.7MB
- 1080×1888 插画 → 512 色 1.33（64 色 2.10），NDJSON 5.4MB
- 1080×1080 hand-avatar → 32 色 0.60，NDJSON 2.4MB

输出 `.png` 旁边写同名 `.json` 统计（W/H/shapes/mae/colors/strokeWidth/aa/ssaaFactor/gapFill/params/vectorVersion）。stdout 会打印 `平均绝对误差 MAE = x.xx`。

### 调参边界（都有实测依据，别乱动）
- `--colors`：默认 512。64 色已可用但渐变偏色带；1024 收益递减，硬上限 4096。
- `--stroke-width`：默认 0=不描边，最像原图（v12 相邻色块共享整数边界，无缝隙）。
- `--min-area`：默认 1（实测最佳）；**不要调大**——实测 2 会把 MAE 抬高数倍（a 图 2.49→5.05），因为碎块并入邻色会吞掉细节。
- `--median`：默认 0=关闭（v12 量化就近吸收过渡带，滤波会抹 1~2px 细节反而抬高 MAE）；需要平滑时显式传 3/5。
- `--underlay-div`：默认 2。v12 平铺无缝隙，底图只是兼容兜底；纯几何验证用 `--gap-fill white`。
- `--gap-fill`：默认 `blur`（兼容旧行为）；`white` 不垫底图，用于对比纯几何误差。
- `--aa`：默认 `ssaa`，`--ssaa-factor` 默认 2。`none`/`fxaa` 边缘更毛。
- `--stroke-under`：描边双通道（描边独立一批垫在填色之下），需配 `--stroke-width > 0`。
- `--force-redraw`：输出与统计都匹配时脚本会跳过重绘，换输出名或加此旗标强制重绘。
- `--revectorize` / `--nocache`：跳过缓存、强制重算（缓存按源图 SHA + 全部参数 + VECTOR_VERSION 键控，存于 `.cache/`）。未知参数直接退出码 2。

## 二、画布 + DSL / CLI / MCP（可编辑流程）

```bash
node cli.js new --width 1200 --height 800 --alias 草图     # 建画布，返回 cv_xxx
node cli.js vectorize <源图> --canvas 草图 --colors 512 --render --out out/a.png
node cli.js query --canvas 草图         # 编号/形状/信息全量状态
node cli.js render --canvas 草图 --out out/b.png --antialias ssaa --ssaa-factor 2
node cli.js list
node cli.js delete --canvas 草图
```

批处理 DSL（`cli.js run --stdin` 或 `run batch.json`，顶层 `{canvas, ops}` 或直接数组）：

```json
[
  {"op":"addStroke","points":[{"x":10,"y":10},{"x":100,"y":80}],"width":6,"color":"#1a2029"},
  {"op":"autoDetectBlocks"},
  {"op":"fillBlock","blockId":"B1","color":"#60a5fa","alpha":0.4,"mode":"hull"},
  {"op":"renderPNG","out":"out/render.png","antialias":"ssaa","ssaaFactor":2}
]
```

常用 op：`addStroke / addEraser / addShape / addSVG / editShapes / addOverlay / addImage / vectorizeImage / autoDetectBlocks / fillBlock / undoFill / clearFills / undo / recolorStrokes / hideStrokes / restoreStrokes / removeStrokes / setBackground / resize / setPaperTexture / renderPNG / listIds / listShapes / canvasInfo / hitTest`。

`vectorizeImage` 的参数：`path`（必填）、`colors`(512)、`median`(0)、`minArea`(1)、`quantCycles`(4)、`strokeMin`(6，不生效)、`strokeWidth`(0)、`strokeUnder`(false)、`layer`(ink/top)、`replace`(true)、`fit`(resize/none)、`gapFill`(blur/dominant/white)、`underlayDiv`(2)、`force`、`cache`。整批形状只压一次历史，一次 `undo` 可整体撤销。

### SVG 导入与形状按索引编辑

```bash
node cli.js svg <源svg> --canvas 草图 --render --out out/svg.png     # 默认 fit=resize 画布改成 SVG 尺寸
node cli.js svg --svg "<svg ...>…</svg>" --canvas 草图 --fit none --scale 2 --offset-x 10 --offset-y 20
node cli.js edit --canvas 草图 --edits-file edits.json --render
```

- DSL：`{"op":"addSVG","path":"..."}` 或 `{"op":"addSVG","svg":"<svg…>"}`，参数 `fit`(resize/none)、`width`、`height`、`scale`、`offset`、`precision`、`layer`、`replace`、`idPrefix`；`{"op":"editShapes","edits":[...],"layer":"ink"}`。
- `editShapes` 每条编辑：`{index, remove?, operations?}` 或 `{from, to}`；index/from/to 是目标图层内按 z 的 0 基整数（`listShapes()` 的 `index`），最多 200 条编辑，先校验后应用，任一失败整批不生效。返回 `{count, edits:['removed 1 at 2', ...]}`。
- 支持：path/rect/circle/ellipse/line/polyline/polygon、`<g>` 继承、transform、线性/径向渐变（绝对坐标）、`<use>`、`<clipPath>`、风格属性；不支持元素跳过后列入 `warnings`。
- 注意：`addSVG` 默认会改画布尺寸；不想改画布传 `fit:'none'`；`replace:true` 才会清空旧 shapes。
- SVG 导出已停用，别尝试 `exportSVG`。

CLI 约定：stdout 永远是单个 JSON；退出码 0=成功、1=业务错误、2=用法错误；错误带 `{code,message,hint}`。

MCP：`node mcp-server.js --home <画布目录>`（stdio）。工具：`canvas_new / canvas_list / canvas_delete / canvas_alias / canvas_draw / canvas_render / canvas_query / canvas_vectorize / canvas_svg / canvas_edit / canvas_sequence`。`canvas_render` 返回 image 内容块 + 落盘路径，形成「画 → 看 → 改」闭环。`canvas_sequence` 可按顺序连续调用多个画布工具（支持 `${步骤名.字段}` 引用前一步结果），免写脚本。

## 三、避坑清单

1. **形状数不是目标**：目标图像素级接近。别为了凑「上万」去删细节（`minArea` 调大会直接失真）。
2. **默认不描边**：浅色细节区对描边最敏感，先保持 0；确需封缝再试 0.3~0.5 或 `--stroke-under --stroke-width 1`。
3. **碎块/毛边**：v12 默认 `median 0`；若确有碎块再显式传 `--median 3`，不要先动 `colors`。
4. **白点/缝隙**：v12 平铺无缝隙，`gapFill=blur` 仅兼容兜底；`underlayDiv` 不要超过 4。
5. **重复矢量化**默认清空旧形状与旧底图（`replace:true`），不会叠黑块；保留旧内容传 `replace:false`。
6. **大片尺寸慢**：耗时随像素增长（百万像素约 2~4 秒）；同参数第二次走缓存秒回。
7. **改名/重跑**：统计 JSON 与 PNG 同目录；`FORCE_REDRAW` 只在怀疑跳过绘制时用。

## 四、验证

```bash
npm test          # 8 套件 316 项断言
node test-svg.js        # SVG 导入 / 形状索引编辑 / DSL / CLI / 持久化
node test-vectorize.js  # 矢量化/缓存/DSL/CLI/image2shapes
```

修改后至少跑 `test-vectorize.js` 与 `test-mcp.js`；对图片输出做像素对比（MAE）再下结论，不要只凭目测。

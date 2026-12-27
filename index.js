// index.js — 包入口：统一从 sketch-engine.js 转发全部公开 API。
// 使 `import { SketchEngine } from 'a4-sketch-engine'` 及 package.json 的
// main/exports 字段可用，也兼容按路径深引 `a4-sketch-engine/sketch-engine.js`。
export * from './sketch-engine.js';

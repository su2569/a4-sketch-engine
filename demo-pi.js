import fs from 'fs';
import { SketchEngine } from './sketch-engine.js';
// 同一份山景，左半用文档原样 segment，右半用 pi 打点，直观对比
const modes = [['segment', 'out/山景-segment.png'], ['pi', 'out/山景-pi.png'], ['ribbon', 'out/山景-ribbon.png']];
for (const [mode, path] of modes) {
  const sk = new SketchEngine(150);
  sk.defaultStrokeMode = mode;
  sk.addStroke({ id: 'ridge', shape: 'free', color: '#2f3b52', points: [{x:90,y:620},{x:240,y:500},{x:380,y:585},{x:520,y:430},{x:660,y:560},{x:800,y:470},{x:950,y:600},{x:1120,y:520}], width: [9,3], alpha: [1,0.55], segments: 30, spacing: mode==='pi'?2:undefined });
  sk.addStroke({ id: 'ground', shape: 'cubic', points: [{x:70,y:900},{x:400,y:860},{x:800,y:950},{x:1170,y:900}], width: [12,12], pressures:[1,0.85,0.5,0.25], alpha: [1,0.4], segments: 30, spacing: mode==='pi'?2:undefined });
  const cx=980, cy=300, r=90;
  for (let q=0;q<4;q++){const a0=Math.PI/2*q,a1=a0+Math.PI/2;const p0={x:cx+r*Math.cos(a0),y:cy+r*Math.sin(a0)},p2={x:cx+r*Math.cos(a1),y:cy+r*Math.sin(a1)};const mx=cx+r*1.1*Math.cos((a0+a1)/2),my=cy+r*1.1*Math.sin((a0+a1)/2);
    sk.addStroke({id:`sun${q+1}`,shape:'quad',points:[p0,{x:mx,y:my},p2],width:[5,5],alpha:[0.9,0.9],color:'#b3541e',segments:20,spacing:mode==='pi'?1.5:undefined});}
  sk.addStroke({id:'trunk',shape:'cubic',points:[{x:250,y:900},{x:245,y:800},{x:265,y:720},{x:255,y:640}],width:[14,5],alpha:[1,1],color:'#3b2f2f',segments:24,spacing:mode==='pi'?2:undefined});
  for(let i=0;i<4;i++){const y=700-i*22,dir=i%2?1:-1;sk.addStroke({id:`branch${i+1}`,shape:'quad',points:[{x:255,y},{x:255+dir*60,y:y-30},{x:255+dir*110,y:y-20}],width:[6,1.5],alpha:[0.95,0.5],color:'#3b2f2f',segments:20,spacing:mode==='pi'?1.5:undefined});}
  for(let i=0;i<9;i++)sk.addStroke({id:`hatch${i+1}`,shape:'line',points:[{x:320+i*26,y:930},{x:360+i*26,y:1010}],width:[3,1],alpha:[0.8,0.25],segments:12,spacing:mode==='pi'?1:undefined});
  sk.autoDetectBlocks(24);
  sk.fillBlock(sk.doc.blocks[0].id,'#dbeafe',0.4,'hull');
  if(sk.doc.blocks[1])sk.fillBlock(sk.doc.blocks[1].id,'#fde68a',0.5,'hull');
  sk.addEraser({from:{x:980,y:300},to:{x:1060,y:300},radius:34});
  await sk.renderPNG(path);
}
// 三联横排
const { createCanvas, loadImage } = await import('@napi-rs/canvas');
const im = await Promise.all(modes.map(m => loadImg(m[1])));
async function loadImg(p){ return loadImage(fs.readFileSync(p)); }
const W = 1240*3, H = 1754;
const c = createCanvas(W, H); const x = c.getContext('2d');
x.fillStyle='#fff'; x.fillRect(0,0,W,H);
im.forEach((i,k)=>x.drawImage(i,k*1240,0));
fs.writeFileSync('out/山景-模式三联.png', c.toBuffer('image/png'));
console.log('done', fs.statSync('out/山景-模式三联.png').size);

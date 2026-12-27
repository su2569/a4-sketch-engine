import fs from 'fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { SketchEngine } from './sketch-engine.js';
const CURVE={shape:'cubic',color:'#000000',points:[{x:600,y:1200},{x:1100,y:700},{x:1700,y:1700},{x:2200,y:1000}],width:[40,12],alpha:[1,1]};
async function rms(mode,seg,spacing){
  const e=new SketchEngine(300);
  e.addStroke({...CURVE,segments:seg,mode,spacing});
  await e.renderPNG('out/_p.png');
  const img=await loadImage(fs.readFileSync('out/_p.png'));
  const c=createCanvas(img.width,img.height);const x=c.getContext('2d');x.drawImage(img,0,0);
  const d=x.getImageData(0,0,img.width,img.height).data,w=img.width;
  const N=600,arr=[];
  for(let i=0;i<=N;i++){
    const t=i/N,pt=e._sample(CURVE.points,'cubic',t),q=e._sample(CURVE.points,'cubic',Math.min(1,t+1e-4));
    let tx=q.x-pt.x,ty=q.y-pt.y;const m=Math.hypot(tx,ty)||1;
    let sp=0;
    for(const dir of[1,-1])for(let k=1;k<=90;k++){
      const px=Math.round(pt.x-ty/m*k*dir),py=Math.round(pt.y+tx/m*k*dir);
      const idx=(py*w+px)*4;
      if((d[idx]+d[idx+1]+d[idx+2])/3<128)sp=k;else break;
    }
    arr.push(sp);
  }
  const W=15,sm=arr.map((_,i)=>{let a=0,n=0;for(let j=Math.max(0,i-W);j<=Math.min(arr.length-1,i+W);j++){a+=arr[j];n++;}return a/n;});
  const res=arr.map((v,i)=>v-sm[i]);
  return Math.sqrt(res.reduce((a,b)=>a+b*b,0)/res.length);
}
console.log('法向半宽抖动 RMS（px，越小越平滑；急弯处含真实内缩，故非纯噪声）');
console.log('ribbon 参照        :', (await rms('ribbon',48)).toFixed(2));
console.log('segment 48段(原稿) :', (await rms('segment',48)).toFixed(2));
for(const sp of [1,2,3,4,6,8,12]){
  console.log(`pi  spacing=${String(sp).padStart(2)}px    :`, (await rms('pi',48,sp)).toFixed(2));
}
for(const seg of [96,192]){
  console.log(`pi  seg=${seg} spacing=3   :`, (await rms('pi',seg,3)).toFixed(2), ' | chain:', (await rms('chain',seg)).toFixed(2));
}

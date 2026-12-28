// The typography benchmark uses five equal-height lanes of white ink on
// dark blue. Taking min(R,G,B) rejects the orange sweep behind the letters.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";

function ink(frame,width,y0,y1) {
  let sum=0,left=width,right=-1,top=y1,bottom=-1,xMoment=0,yMoment=0;
  const plane=new Uint8Array(width*(y1-y0));
  for(let y=y0;y<y1;y++) for(let x=0;x<width;x++) {
    const p=(y*width+x)*3;
    const value=Math.max(0,Math.min(frame[p],frame[p+1],frame[p+2])-64);
    if(!value) continue;
    plane[(y-y0)*width+x]=value;
    sum+=value; xMoment+=x*value; yMoment+=(y-y0)*value;
    if (value>64) {
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y-y0);bottom=Math.max(bottom,y-y0);
    }
  }
  return {plane,sum,box:right>=0?[left,top,right+1,bottom+1]:null,
    center:sum?[xMoment/sum,yMoment/sum]:null};
}

// Search integral shifts on an unchanged viewport. Include ink shifted out
// of the viewport in the residual, so cropping cannot improve the score.
export function compareInk(reference,candidate,width,height) {
  assert.equal(reference.length,width*height*3);
  assert.equal(candidate.length,reference.length);
  const a=ink(reference,width,0,height),b=ink(candidate,width,0,height);
  const summary=({sum,box,center})=>({sum,box,center});
  const result={reference:summary(a),candidate:summary(b)};
  if(!a.sum || !b.sum) return result;
  const points=[];
  for(let i=0;i<a.plane.length;i++) if (a.plane[i]) points.push(i);
  const residual=(dx,dy)=>{
    let shared=0;
    for(const i of points) {
      const x=i%width+dx,y=Math.floor(i/width)+dy;
      if(x>=0 && x<width && y>=0 && y<height)
        shared+=Math.min(a.plane[i],b.plane[i+dx+width*dy]);
    }
    return 1-2*shared/(a.sum+b.sum);
  };
  const unshifted=residual(0,0);
  let best={dx:0,dy:0,residual:unshifted};
  for(let dy=-4;dy<=4;dy++) for(let dx=-4;dx<=4;dx++) {
    const error=residual(dx,dy);
    if(error<best.residual) best={dx,dy,residual:error};
  }
  return {...result,unshifted,best};
}

export async function inspectTypography(directory) {
  const doc=JSON.parse(await readFile(join(directory,"fragment-motion.json"),"utf8"));
  const {width,height,durationFrames}=doc.composition;
  assert.ok([960,640].includes(width) && [540,360].includes(height) && doc.layers.length===5);
  const times=[...new Set([0,10,20,Math.floor(durationFrames/2),durationFrames-1])];
  const stride=width*height*3;
  const decode=mode=>{
    const file=join(directory,"fragment-motion-"+mode+"-3.mp4");
    const bytes=execFileSync(process.env.FFMPEG??"ffmpeg",["-nostdin","-v","error","-i",file,
      "-vf","select="+times.map(f=>"eq(n\\,"+f+")").join("+"),"-fps_mode","passthrough",
      "-pix_fmt","rgb24","-f","rawvideo","-"],{maxBuffer:stride*(times.length+1)});
    assert.equal(bytes.length,times.length*stride);
    return bytes;
  };
  const a=decode("browser-overlay"),b=decode("native");
  return times.map((frame,index)=>({frame,bands:doc.layers.map(({id},lane)=>{
    const start=index*stride+lane*stride/5;
    const slice=buffer=>buffer.subarray(start,start+stride/5);
    return {id,...compareInk(slice(a),slice(b),width,height/5)};
  })}));
}

if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  const [directory,report]=process.argv.slice(2);
  assert.ok(directory && report,"Supply a typography benchmark directory and a new report path");
  await writeFile(report,JSON.stringify(await inspectTypography(directory),null,2)+"\n",{flag:"wx"});
}

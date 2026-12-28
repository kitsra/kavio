import { backendTest } from "./backend.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { convert } from "./migrate.mjs";
import { renderComposition, getDirectRenderSupport } from "../../packages/render/dist/index.js";
import { ff } from "../../benchmarks/agent-editing/cuts.mjs";

const size={width:160,height:90};
const timing={type:"sequence",segments:[
  {durationFrames:6,to:0.5,timing:{type:"stagger",childCount:2,childIndex:1,eachFrames:2,
    timing:{type:"tween",durationFrames:4,easing:"linear"}}},
  {durationFrames:4,to:1}
]};
const doc={version:"0.1",composition:{...size,durationFrames:10,fps:24,background:"#000000"},
  assets:{},layers:[{id:"tile",type:"shape",shape:"rect",startFrame:0,durationFrames:10,
    position:{x:0,y:20},anchor:"top-left",size:{width:32,height:48},fill:"#c8c8c8",
    keyframes:{x:[{frame:0,value:0,timing},{frame:9,value:96}]},
    effects:[{type:"contrast",value:0.5},{type:"brightness",value:0.5}]}],
  exports:[{name:"motion",format:"mp4",...size,crf:12}]};

const held=structuredClone(doc);
held.layers[0].keyframes.x=[{frame:0,value:0,easing:"hold"},{frame:4,value:16},{frame:9,value:96}];

test("earlier candidates refuse every outgoing hold, including nested timing",()=>{
  const source=structuredClone(doc);
  source.layers[0].keyframes.x[0].timing.segments[0].timing.timing.easing="hold";
  source.layers[0].keyframes.y=[{frame:0,value:20,easing:"hold"},{frame:4,value:25}];
  const next=convert(source,"1.0-rc.9").document;
  assert.deepEqual(convert(next,"0.1").document,source);
  for (let i=1;i<=8;i++) {
    const version="1.0-rc."+i;
    assert.throws(()=>convert(next,version),{code:"LOSSY_DOWNGRADE",paths:[
      "/layers/0/keyframes/x/0/timing/segments/0/timing/timing/easing",
      "/layers/0/keyframes/y/0/easing"
    ]});
    assert.throws(()=>convert({...next,version},"0.1"));
    assert.deepEqual(convert(convert(doc,version).document,"0.1").document,doc);
  }
});

for (const [label,source,positions] of [
  ["nested sequence and stagger",doc,[0,0,0,16,32,48,48,64,80,96]],
  ["hold followed by linear motion",held,[0,0,0,0,16,32,48,64,80,96]]
]) test(label+" preserve frame positions and canonical effect order",
  {skip:process.env.KAVIO_MIGRATION_E2E!=="1"},async t=>{
    const dir=mkdtempSync(join(tmpdir(),"kavio-semantics-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const upgraded=convert(source,"1.0-rc.9");
    const restored=convert(JSON.parse(JSON.stringify(upgraded.document)),"0.1").document;
    assert.equal(getDirectRenderSupport(source).ok,false);
    const modes=[{renderMode:"browser-overlay"},{renderMode:"native",compositor:"cpu"}];
    if (process.platform==="darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes) await backendTest(t,options,options.compositor??options.renderMode,async()=>{
      const images=[];
      for (const input of [source,restored]) {
        const result=await renderComposition(input,{...options,preset:"motion",outDir:mkdtempSync(join(dir,"out-"))});
        assert.ok(result.ok,JSON.stringify(result.errors));
        assert.equal(result.timings.renderMode,options.renderMode);
        if (options.compositor) assert.equal(result.native.compositor,options.compositor);
        const pixels=ff("-i",result.outputPath,"-pix_fmt","gray","-fps_mode","passthrough","-f","rawvideo","-");
        const stride=size.width*size.height;
        assert.equal(pixels.length,10*stride);
        for (const [frame,x] of positions.entries()) {
          const offset=frame*stride+44*size.width;
          const row=pixels.subarray(offset,offset+size.width);
          assert.equal(row.findIndex(y=>y>50),x,"left edge at frame "+frame);
          assert.equal(row.findLastIndex(y=>y>50),x+31,"right edge at frame "+frame);
          // Brightness precedes contrast even though the document lists it second.
          // 200 * .5 then contrast .5 about 127.5 gives 113.75. Reversal gives 81.875.
          assert.ok(Math.abs(row[x+16]-114)<=4,"unexpected midpoint "+row[x+16]);
        }
        images.push(pixels);
      }
      assert.ok(images[0].equals(images[1]));
    });
  });

const stops=[{offset:0,color:"#000000"},{offset:1,color:"#ffffff"}];
const paint={version:"0.1",composition:{width:128,height:64,fps:24,durationFrames:1,background:"#808080"},
  assets:{},layers:["linear","radial"].map((kind,i)=>({
    id:kind,type:"shape",shape:"rect",startFrame:0,durationFrames:1,fill:"#ff0000",
    size:{width:64,height:64},position:{x:i*64,y:0},anchor:"top-left",blendMode:i?"screen":"multiply",
    gradient:kind==="linear"?{kind,angle:90,stops}:{kind,stops}
  })),exports:[{name:"poster",format:"png",width:128,height:64}]};

test("older readers cannot silently discard gradients or blend modes",()=>{
  const next=convert(paint,"1.0-rc.9").document;
  for (const version of ["1.0-rc.1","1.0-rc.2"]) {
    assert.throws(()=>convert(next,version),error=>{
      assert.equal(error.code,"LOSSY_DOWNGRADE");
      assert.deepEqual(error.paths,["/layers/0/blendMode","/layers/0/gradient","/layers/1/blendMode","/layers/1/gradient"]);
      return true;
    });
    assert.throws(()=>convert({...next,version},"0.1"));
    const old=convert(doc,version).document;
    assert.deepEqual(convert(old,"1.0-rc.9").document,convert(doc,"1.0-rc.9").document);
  }
});

test("linear multiply and radial screen survive candidate playback",
  {skip:process.env.KAVIO_MIGRATION_E2E!=="1"},async t=>{
    const dir=mkdtempSync(join(tmpdir(),"kavio-paint-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const upgraded=convert(paint,"1.0-rc.9");
    const restored=convert(JSON.parse(JSON.stringify(upgraded.document)),"0.1").document;
    assert.deepEqual(restored,paint);
    const modes=[{renderMode:"browser-overlay"},{renderMode:"native",compositor:"cpu"}];
    if (process.platform==="darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes) await backendTest(t,options,options.compositor??options.renderMode,async()=>{
      const images=[];
      for (const input of [paint,restored]) {
        const result=await renderComposition(input,{...options,preset:"poster",outDir:mkdtempSync(join(dir,"out-"))});
        assert.ok(result.ok,JSON.stringify(result.errors));
        assert.equal(result.timings.renderMode,options.renderMode);
        if (options.compositor) assert.equal(result.native.compositor,options.compositor);
        const rgb=ff("-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-");
        assert.equal(rgb.length,128*64*3);
        // Pixel centers span 64 px horizontally and a 32 px radial radius.
        for (const [x,y] of [[0,32],[31,32],[63,32],[95,31],[80,31],[127,63]]) {
          const value=x<64 ? 128*(x+0.5)/64 : 128+127*Math.min(1,Math.hypot(x-95.5,y-31.5)/32);
          const pos=(y*128+x)*3;
          for (const channel of rgb.subarray(pos,pos+3))
            assert.ok(Math.abs(value-channel)<3,"Unexpected gradient at "+[x,y]+": "+channel+" vs "+value);
        }
        images.push(rgb);
      }
      assert.ok(images[0].equals(images[1]));
    });
  });

test("subtitle assets retain relative paths and exact cue boundaries",
  {skip:process.env.KAVIO_MIGRATION_E2E!=="1"},async t=>{
    const dir=mkdtempSync(join(tmpdir(),"kavio-caption-migration-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const size={width:320,height:120};
    const original={version:"0.1",composition:{...size,durationFrames:4,fps:24,background:"#000000"},
      assets:{words:{type:"subtitle",src:"words.vtt"}},
      layers:[{id:"cue",type:"caption",startFrame:0,durationFrames:4,position:{x:0,y:0},size,anchor:"top-left",
        source:{kind:"vtt",asset:"words"},style:{fontFamily:"Inter",fontSize:42,color:"#ffffff",align:"center"}}],
      exports:[{name:"clip",format:"mp4",...size}]};
    const next=convert(original,"1.0-rc.9").document;
    for (const version of ["1.0-rc.1","1.0-rc.2"])
      assert.throws(()=>convert(next,version),e=>e.code==="LOSSY_DOWNGRADE" && e.paths[0]==="/assets/words");
    const restored=convert(JSON.parse(JSON.stringify(next)),"0.1").document;
    assert.deepEqual(restored,original);
    writeFileSync(join(dir,"words.vtt"),"WEBVTT\n\n00:00:00.042 --> 00:00:00.125\nHello\n");
    const modes=[{renderMode:"browser-overlay"},{renderMode:"native",compositor:"cpu"}];
    if (process.platform==="darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes) await backendTest(t,options,options.compositor??options.renderMode,async()=>{
      const images=[];
      for (const input of [original,restored]) {
        const result=await renderComposition(input,{...options,preset:"clip",subtitleRoot:dir,
          outDir:mkdtempSync(join(dir,"out-"))});
        assert.ok(result.ok,JSON.stringify(result.errors));
        assert.equal(result.timings.renderMode,options.renderMode);
        if (options.compositor) assert.equal(result.native.compositor,options.compositor);
        const gray=ff("-i",result.outputPath,"-pix_fmt","gray","-fps_mode","passthrough","-f","rawvideo","-");
        const stride=size.width*size.height;
        assert.equal(gray.length,4*stride);
        for (let n=0;n<4;n++) {
          const visible=gray.subarray(n*stride,(n+1)*stride).filter(value=>value>160).length;
          assert.ok(n===1 || n===2 ? visible>100 : visible===0,"Cue visibility at frame "+n);
        }
        images.push(gray);
      }
      assert.ok(images[0].equals(images[1]));
    });
  });

const layout={...doc,layers:[
  {id:"dot",type:"shape",shape:"circle",position:{x:8,y:20},anchor:"top-left",size:{width:48,height:48},
    startFrame:0,durationFrames:10,fill:"#ffffff"},
  {id:"label",type:"text",text:"A !",position:{x:60,y:0},anchor:"top-left",size:{width:96,height:90},
    startFrame:0,durationFrames:10,style:{fontFamily:"Inter, sans-serif",fontSize:24,direction:"rtl",color:"#ffffff"}}
],exports:[{name:"layout",format:"png",frame:0,...size}]};

test("circle, paragraph direction and font stack conversions preserve registered literal names",()=>{
  const next=convert(layout,"1.0-rc.9").document;
  assert.deepEqual(convert(next,"0.1").document,layout);
  for (const n of [1,2,3,4]) {
    const target="1.0-rc."+n;
    assert.throws(()=>convert(next,target),e=>{
      assert.equal(e.code,"LOSSY_DOWNGRADE");
      assert.deepEqual(e.paths,["/layers/0/shape","/layers/1/style/direction","/layers/1/style/fontFamily"]);
      return true;
    });
    const old=structuredClone(layout);
    old.layers[0].shape="rect";
    delete old.layers[1].style.direction;
    assert.throws(()=>convert({...old,version:target},"0.1"),/Unsupported layout/);
    old.assets.brand={type:"font",src:"test.ttf",family:"Inter, sans-serif"};
    assert.deepEqual(convert(convert(old,target).document,"0.1").document,old);
  }
  for (const patch of [{radius:1},{size:{width:48,height:47}},{size:{width:0,height:0}}])
    assert.throws(()=>convert({...layout,layers:[{...layout.layers[0],...patch}]},"1.0-rc.9"));
  for (const style of [{direction:"auto"},{fontFamily:"Inter, Missing"}])
    assert.throws(()=>convert({...layout,layers:[{...layout.layers[1],style}]},"1.0-rc.9"));
});

test("circle corners, center and visible directed text survive candidate conversion",
  {skip:process.env.KAVIO_MIGRATION_E2E!=="1"},async t=>{
    const dir=mkdtempSync(join(tmpdir(),"kavio-layout-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const fixture=structuredClone(layout);
    fixture.assets.fallback={type:"font",family:"Noto Serif",weight:400,style:"normal",
      src:fileURLToPath(new URL("../../native/vendor/filmcraft/assets/fonts/NotoSerif-Regular.ttf",import.meta.url))};
    fixture.layers[1].style.fontFamily='Inter, "Noto Serif"';
    fixture.layers[1].text="Ǆ";
    const restored=convert(JSON.parse(JSON.stringify(convert(fixture,"1.0-rc.9").document)),"0.1").document;
    const modes=[{renderMode:"browser-overlay"},{renderMode:"native",compositor:"cpu"}];
    if (process.platform==="darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes) await backendTest(t,options,options.compositor??options.renderMode,async()=>{
      const images=[];
      for (const input of [fixture,restored]) {
        const result=await renderComposition(input,{...options,preset:"layout",outDir:mkdtempSync(join(dir,"out-"))});
        assert.ok(result.ok,JSON.stringify(result.errors));
        assert.equal(result.timings.renderMode,options.renderMode);
        if (options.compositor) assert.equal(result.native.compositor,options.compositor);
        const image=ff("-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-");
        assert.equal(image.length,160*90);
        for (const x of [10,53]) for (const y of [22,65]) assert.ok(image[y*160+x]<5);
        assert.ok(image[44*160+32]>245);
        assert.ok(image.some((value,i)=>i%160>=60 && value>180),"missing label");
        images.push(image);
      }
      assert.ok(images[0].equals(images[1]));
    });
  });

const inkSize={width:400,height:100};
const inkStops=[{offset:0,color:"#ff0000"},{offset:1,color:"#0000ff"}];
const inkLinear={kind:"linear",angle:90,stops:inkStops};
const inkRadial={kind:"radial",stops:inkStops};
function inkScene(type) {
  const text="MMMM MMMM";
  const layer={id:"ink",type,startFrame:0,durationFrames:4,position:{x:0,y:0},size:inkSize,
    style:{fontFamily:"Inter",fontSize:44,align:"center",gradient:inkLinear}};
  if (type==="text") layer.text=text;
  else layer.source={kind:"inline",cues:[{startFrame:0,endFrame:4,text}]};
  return {version:"0.1",composition:{...inkSize,durationFrames:4,fps:24,background:"#000000"},
    assets:{},layers:[layer],exports:[{name:"ink",format:"png",frame:2,...inkSize,
      layerOverrides:{ink:{style:{gradient:inkRadial}}}}]};
}

test("style gradients are atomic in presets and all earlier readers report every incompatible path",async()=>{
  const {applyExportPreset}=await import("../../packages/core/dist/index.js");
  for (const type of ["text","caption"]) {
    const source=inkScene(type);
    const next=convert(source,"1.0-rc.9").document;
    const restored=convert(next,"0.1").document;
    assert.deepEqual(restored,source);
    const applied=applyExportPreset(restored,"ink");
    assert.deepEqual(applied.layers[0].style.gradient,inkRadial);
    assert.deepEqual(restored.layers[0].style.gradient,inkLinear);
    assert.equal(applied.layers[0].style.fontSize,44);
    for (let n=1;n<=5;n++) {
      const version="1.0-rc."+n;
      assert.throws(()=>convert(next,version),e=>{
        assert.equal(e.code,"LOSSY_DOWNGRADE");
        assert.deepEqual(e.paths,["/layers/0/style/gradient","/exports/0/layerOverrides/ink/style/gradient"]);
        return true;
      });
      assert.throws(()=>convert({...next,version},"0.1"));
    }
    const override=source.exports[0].layerOverrides.ink.style;
    override.gradient={...inkRadial,stops:inkStops.slice().reverse()};
    assert.throws(()=>convert(source,"1.0-rc.9"),e=>e.errors?.some(row=>row.path.includes("gradient")));
    delete source.layers[0].style.gradient;
    delete override.gradient;
    Object.assign(override,{direction:"ltr",fontFamily:"Inter, sans-serif"});
    assert.throws(()=>convert(source,"1.0-rc.4"),e=>e.code==="LOSSY_DOWNGRADE" &&
      e.paths.join(",")==="/exports/0/layerOverrides/ink/style/direction,/exports/0/layerOverrides/ink/style/fontFamily");
    assert.deepEqual(convert(convert(source,"1.0-rc.5").document,"0.1").document,source);
  }
});

test("text and caption ink survives conversion and uses the selected export paint",
  {skip:process.env.KAVIO_MIGRATION_E2E!=="1"},async t=>{
    const dir=mkdtempSync(join(tmpdir(),"kavio-ink-migration-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const modes=[{renderMode:"browser-overlay"},{renderMode:"native",compositor:"cpu"}];
    if (process.platform==="darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes) await backendTest(t,options,options.compositor??options.renderMode,async()=>{
      for (const type of ["text","caption"]) {
        const fixture=inkScene(type);
        // Reverse the linear paint in the preset to distinguish it from the base layer.
        fixture.exports[0].layerOverrides.ink.style.gradient={...inkLinear,angle:-90};
        const restored=convert(JSON.parse(JSON.stringify(convert(fixture,"1.0-rc.9").document)),"0.1").document;
        const images=[];
        for (const input of [fixture,restored]) {
          const result=await renderComposition(input,{...options,preset:"ink",outDir:mkdtempSync(join(dir,"out-"))});
          assert.ok(result.ok,JSON.stringify(result.errors));
          assert.equal(result.timings.renderMode,options.renderMode);
          if (options.compositor) assert.equal(result.native.compositor,options.compositor);
          const rgb=ff("-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-");
          assert.equal(rgb.length,400*100*3);
          let blueLeft=0,redRight=0;
          for (let i=0;i<rgb.length;i+=3) {
            const x=(i/3)%400;
            if (x<150 && rgb[i+2]>rgb[i]+50) blueLeft++;
            if (x>250 && rgb[i]>rgb[i+2]+50) redRight++;
          }
          assert.ok(blueLeft>100 && redRight>100,type+" override ink counts "+[blueLeft,redRight]);
          images.push(rgb);
        }
        assert.ok(images[0].equals(images[1]));
      }
    });
  });

function maskedPanel(src,mode) {
  const size={width:120,height:60};
  return {version:"0.1",composition:{...size,durationFrames:2,fps:30,background:"#000000"},
    assets:{matte:{type:"image",src}},layers:[{id:"panel",type:"shape",shape:"rect",size,fill:"#ffffff",
      position:{x:0,y:0},startFrame:0,durationFrames:2,
      mask:{source:{kind:"asset",asset:"matte",...(mode && {mode})}}}],
    exports:[{name:"mask",format:"mp4",...size,crf:10}]};
}

test("luminance masks require candidate seven and earlier alpha defaults still round-trip",()=>{
  const source=maskedPanel("mask.png","luminance");
  const next=convert(source,"1.0-rc.9").document;
  assert.deepEqual(convert(next,"0.1").document,source);
  for (let i=1;i<=6;i++) {
    const version="1.0-rc."+i;
    assert.throws(()=>convert(next,version),error=>{
      assert.equal(error.code,"LOSSY_DOWNGRADE");
      assert.deepEqual(error.paths,["/layers/0/mask/source/mode"]);
      return true;
    });
    assert.throws(()=>convert({...next,version},"0.1"));
    for (const mode of [undefined,"alpha"]) {
      const stable=maskedPanel("mask.png",mode);
      const old=convert(stable,version).document;
      assert.deepEqual(convert(convert(old,"1.0-rc.9").document,version).document,old);
    }
  }
  assert.throws(()=>convert(maskedPanel("mask.png","unknown"),"1.0-rc.9"));
});

test("older readers reject inverted asset masks on input and report all downgrade paths",()=>{
  for (const mode of [undefined,"alpha","luminance"]) {
    const source=maskedPanel("mask.png",mode);
    source.layers[0].mask.invert=true;
    const next=convert(source,"1.0-rc.9").document;
    assert.deepEqual(convert(next,"0.1").document,source);
    const eighth=convert(next,"1.0-rc.8").document;
    assert.deepEqual(convert(eighth,"1.0-rc.9").document,next);
    for (let i=1;i<=7;i++) {
      const version="1.0-rc."+i;
      const paths=["/layers/0/mask/invert"];
      if (i<7 && mode==="luminance") paths.unshift("/layers/0/mask/source/mode");
      assert.throws(()=>convert(next,version),{code:"LOSSY_DOWNGRADE",paths});
      assert.throws(()=>convert({...next,version},"0.1"));
    }
    source.layers[0].mask.invert=false;
    assert.deepEqual(convert(convert(source,"1.0-rc.7").document,"0.1").document,source);
    source.layers[0].mask={source:{kind:"shape",shape:"rect"},invert:true};
    assert.deepEqual(convert(convert(source,"1.0-rc.1").document,"0.1").document,source);
  }
});

test("candidate image masks preserve alpha and brightness in decoded pixels",
  {skip:process.env.KAVIO_MIGRATION_E2E!=="1"},async t=>{
    const dir=mkdtempSync(join(tmpdir(),"kavio-mask-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const path=join(dir,"mask.png");
    const rgba=join(dir,"mask.rgba");
    writeFileSync(rgba,Buffer.from([0,0,0,255,255,255,255,128,255,0,0,255,0,255,0,255,0,0,255,255,255,255,255,0]));
    ff("-f","rawvideo","-pix_fmt","rgba","-s","6x1","-i",rgba,"-frames:v","1",path);
    const modes=[{renderMode:"browser-overlay"},{renderMode:"native",compositor:"cpu"}];
    if (process.platform==="darwin") modes.push({renderMode:"native",compositor:"metal"});
    for (const options of modes)
      await backendTest(t,options,options.compositor??options.renderMode,async()=>{
        for (const mode of ["alpha","luminance"]) for (const invert of [false,true]) {
          const original=maskedPanel(path,mode);
          original.layers[0].mask.invert=invert;
          const next=convert(original,"1.0-rc.9").document;
          const restored=convert(JSON.parse(JSON.stringify(next)),"0.1").document;
          let reference;
          for (const input of [original,restored]) {
            const result=await renderComposition(input,{...options,preset:"mask",outDir:mkdtempSync(join(dir,"out-"))});
            assert.ok(result.ok,JSON.stringify(result.errors));
            assert.equal(result.timings.renderMode,options.renderMode);
            if (options.compositor) assert.equal(result.native.compositor,options.compositor);
            const pixels=ff("-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-");
            assert.equal(pixels.length,2*120*60);
            const levels=mode==="alpha"?[255,128,255,255,255,0]:[0,128,54,182,18,0];
            for (const frame of [0,1]) for (const [i,value] of levels.entries())
              assert.ok(Math.abs(pixels[(frame*60+30)*120+10+i*20]-(invert?255-value:value))<=12,mode+" swatch "+i);
            if (reference) assert.ok(reference.equals(pixels));
            reference=pixels;
          }
        }
      });
  });

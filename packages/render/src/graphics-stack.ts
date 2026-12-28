import type { KavioDocument, KavioLayer } from "@kitsra/kavio-schema";
import type { PlaywrightDriver } from "./playwright-driver.js";
import { renderError } from "./errors.js";

export interface GraphicsPlane {
  beforeVideo: number;
  layers: KavioLayer[];
}

/** A run of adjacent graphics can share one RGBA plane. Keep the existing
 * single overlay path whenever no visible video needs to cover graphics. */
export function graphicsStack(view: KavioDocument): GraphicsPlane[] {
  const ordered = view.layers.map((layer,index) => ({layer,z:layer.z ?? index})).sort((a,b)=>a.z-b.z);
  const planes: GraphicsPlane[] = [];
  let videos = 0, interleaved = false;
  for (const {layer,z} of ordered) {
    if (layer.type === "video") {
      videos++;
      if (!interleaved) interleaved = planes.some(plane => plane.layers.some(other =>
        other.startFrame < layer.startFrame + layer.durationFrames && layer.startFrame < other.startFrame + other.durationFrames));
    } else {
      if (planes.at(-1)?.beforeVideo !== videos) planes.push({beforeVideo:videos,layers:[]});
      planes.at(-1)!.layers.push({...layer,z});
    }
  }
  return interleaved ? planes : [];
}

/** Empty means the usual single overlay can be captured without splitting. */
export function planBrowserGraphics(view: KavioDocument) {
  const planes = graphicsStack(view);
  checkGraphicsStack(view,planes);
  return planes.map(({beforeVideo,layers})=>({beforeVideo,layerIds:layers.map(layer=>layer.id)}));
}

export function checkGraphicsStack(view: KavioDocument, planes: GraphicsPlane[]) {
  if (!planes.length) return;
  if (planes.length > 8 || planes.length * view.composition.width * view.composition.height * 4 > 256*1024*1024)
    throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",path:"layers",
      message:"Interleaved browser rendering supports up to eight graphics planes and 256 MiB of raw planes per frame."});
  for (const track of view.tracks ?? []) {
    if (!planes.some(plane => track.clips.every(clip => plane.layers.some(layer => layer.id === clip.layerId))))
      throw renderError({code:"ASSET_UNSUPPORTED",stage:"render",path:"tracks",
        message:"Browser transition tracks must stay within one graphics plane. Use native for interleaved track transitions."});
  }
}

/** Interleave PNG packets in frame-major order. Each write awaits the
 * encoder queue so only one extra screenshot is held by this producer. */
export async function captureGraphicsStack(driver: PlaywrightDriver, view: KavioDocument,
    planes: GraphicsPlane[], push: (bytes: Uint8Array)=>Promise<void>, signal: AbortSignal) {
  const drivers: PlaywrightDriver[] = [];
  const started = performance.now();
  function check() {
    if (signal.aborted) throw renderError({code:"RENDER_CANCELLED",stage:"render",message:"Browser plane capture cancelled."});
  }
  try {
    for (const {layers} of planes) {
      check();
      const page = drivers.length ? driver.createSibling() : driver;
      drivers.push(page);
      const tracks = (view.tracks ?? []).filter(track => track.clips.every(clip => layers.some(l=>l.id===clip.layerId)));
      // A transparent guard row forces Chromium to use RGBA even when an
      // opaque layer covers the stage. Switching PNG colour type mid-pipe
      // would reset FFmpeg's filters and lose the plane ordinal.
      const viewport={width:view.composition.width,height:view.composition.height+1,deviceScaleFactor:1};
      await page.open({...view,layers,tracks,audio:[],composition:{...view.composition,background:"transparent"},
        exports:[{...view.exports[0]!,background:"transparent"}]},{viewport});
    }
    const openMs = performance.now()-started;
    let evaluateMs=0,screenshotMs=0;
    const preset=view.exports[0]!;
    const start=preset.format==="png" ? preset.frame ?? 0 : 0;
    const end=preset.format==="png" ? start+1 : view.composition.durationFrames;
    for (let frame=start;frame<end;frame++) for (const page of drivers) {
      check();
      const capture=await page.renderFrame(frame,{omitBackground:true});
      evaluateMs+=capture.timing?.evaluateMs ?? 0;
      screenshotMs+=capture.timing?.screenshotMs ?? 0;
      await push(capture.bytes);
    }
    return {openMs,evaluateMs,screenshotMs};
  } finally {
    const cleanup=await Promise.allSettled(drivers.slice(1).map(page=>page.close()));
    await driver.close();
    const failed=cleanup.find(item=>item.status==="rejected");
    if (failed?.status==="rejected") throw failed.reason;
  }
}

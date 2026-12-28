import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { KavioDocument, KavioLayer } from "@kitsra/kavio-schema";
import { getCanvasDimensions, resolveLayout } from "@kitsra/kavio-core";
import { compileNativeScene, getNativeRenderSupport } from "./native-scene.js";
import { PlaywrightSession } from "./playwright-driver.js";
import { renderError } from "./errors.js";

function refuse(path: string, message: string): never {
  throw renderError({ code:"ASSET_UNSUPPORTED", stage:"render", path, message });
}

/** Operates on a resolved, validated export. No files or browser are opened
 * during planning. Every unsupported plane retains its own stacking slot. */
export function planStaticHybrid(view: KavioDocument) {
  const size = getCanvasDimensions(view.composition);
  const planes: KavioLayer[] = [];
  const assets = { ...view.assets };
  const tracked = new Set(view.tracks?.flatMap(t => t.clips.map(c => c.layerId)));
  const layers = view.layers.map((layer,index): KavioLayer => {
    const support = getNativeRenderSupport({ ...view, tracks:[], layers:[layer] });
    if (support.ok) return layer;
    const mask = layer.mask?.source;
    if (mask?.kind === "asset") {
      const matte = view.assets[mask.asset];
      if (matte?.type !== "image" || !isAbsolute(matte.src))
        refuse("layers."+index+".mask","Static hybrid masks require a local image.");
    }
    const movingShape = layer.type === "shape" && layer.keyframes !== undefined && !layer.effects?.length;
    const fadingText = layer.type === "text" && layer.keyframes !== undefined &&
      Object.keys(layer.keyframes).every(key => key === "opacity");
    if ((layer.blendMode && layer.blendMode !== "normal") || (layer.type !== "shape" && layer.type !== "text") || (layer.keyframes && !movingShape && !fadingText) || layer.transitionIn ||
        layer.transitionOut || tracked.has(layer.id) ||
        (layer.type === "text" && layer.textMotion) || layer.startFrame >= view.composition.durationFrames)
      refuse("layers."+index, "Static hybrid capture cannot flatten this layer. " + support.reason);
    if (planes.length >= 8) refuse("layers."+index, "Static hybrid capture supports at most eight browser layers.");
    if (layer.type === "text" && Object.values(view.assets).some(a => a.type === "font" && !isAbsolute(a.src)))
      refuse("assets", "Hybrid text requires absolute local font sources.");
    let asset = "kavio_hybrid_" + index;
    while (Object.hasOwn(assets, asset)) asset += "_";
    assets[asset] = { type:"image", src:join(tmpdir(),asset+".png") };
    if (movingShape) {
      // Capture local content once. Keeping the original transform on the
      // image prevents clipping when the first key is outside the viewport.
      const {width,height} = resolveLayout(layer,size).size;
      if (!width || !height || !Number.isInteger(width) || !Number.isInteger(height))
        refuse("layers."+index+".size","Moving hybrid shapes need integral pixel dimensions.");
      const {keyframes,position,anchor,scale,opacity,rotation,z,track,...art} = layer;
      planes.push({...art, size:{width,height}, position:{x:0,y:0}});
      return {type:"image", id:layer.id, asset, fit:"fill", startFrame:layer.startFrame,
        durationFrames:layer.durationFrames, size:{width,height}, ...(keyframes && {keyframes}),
        ...(position && {position}), ...(anchor && {anchor}), ...(scale !== undefined && {scale}),
        ...(rotation !== undefined && {rotation}), ...(opacity !== undefined && {opacity}),
        ...(z !== undefined && {z}), ...(track !== undefined && {track})};
    }
    if (fadingText) {
      // Full-canvas text can include ink or shadows outside its layout box.
      const {keyframes,opacity,...art} = layer;
      planes.push(art);
      return {type:"image", id:layer.id, asset, fit:"fill", startFrame:layer.startFrame,
        durationFrames:layer.durationFrames, position:{x:0,y:0}, size, ...(keyframes && {keyframes}),
        ...(opacity !== undefined && {opacity}), ...(layer.z !== undefined && {z:layer.z})};
    }
    planes.push(layer);
    return { type:"image", id:layer.id, asset, fit:"fill", startFrame:layer.startFrame,
      durationFrames:layer.durationFrames, position:{x:0,y:0}, size, ...(layer.z !== undefined && {z:layer.z}) };
  });
  const scene = compileNativeScene({ ...view, assets, layers });
  // An unmaterialized plan must never read a coincidentally named local file.
  for (const layer of scene.layers) {
    if (layer.content.kind === "image" && planes.some(p => p.id === layer.id)) layer.content.path = "";
  }
  return { scene, planes };
}

export async function captureStaticHybrid(view: KavioDocument, plan: ReturnType<typeof planStaticHybrid>,
  directory: string, timeoutMs: number, signal?: AbortSignal) {
  const session = new PlaywrightSession();
  const start = performance.now();
  let revision = "";
  let stopped: "abort" | "timeout" | undefined;
  let closing: Promise<void> | undefined;
  function stop(reason: "abort" | "timeout") {
    stopped ??= reason;
    closing ??= session.close();
    void closing.catch(() => undefined);
  }
  function check() {
    if (signal?.aborted || stopped === "abort") throw renderError({ code:"RENDER_CANCELLED",stage:"render",message:"Hybrid capture cancelled." });
    if (stopped === "timeout") throw renderError({ code:"RENDER_TIMEOUT",stage:"render",message:"Hybrid capture exceeded the native render deadline." });
  }
  const abort = () => stop("abort");
  signal?.addEventListener("abort",abort,{once:true});
  const timer = setTimeout(()=>stop("timeout"),timeoutMs);
  try {
    for (const [index, layer] of plan.planes.entries()) {
      check();
      const target = plan.scene.layers.find(l => l.id === layer.id);
      if (target?.content.kind !== "image") refuse("layers", "Missing hybrid image plane.");
      const driver = session.createDriver();
      try {
        const mask = layer.mask?.source;
        const assets = Object.fromEntries(Object.entries(view.assets).filter(([id,asset]) =>
          (layer.type === "text" && asset.type === "font") || (mask?.kind === "asset" && mask.asset === id)
        ));
        const dimensions = {width:target.width,height:target.height};
        await driver.open({ ...view, assets, layers:[layer], tracks:[], audio:[],
          composition:{...view.composition, ...dimensions, background:"transparent"},
          exports:[{ ...view.exports[0]!, ...dimensions, background:"transparent" }] });
        revision = driver.chromiumVersion ?? "unknown";
        check();
        const frame = await driver.renderFrame(layer.startFrame,{omitBackground:true});
        check();
        const path = join(directory,index+".png");
        await writeFile(path,frame.bytes);
        target.content.path = path;
      } finally { await driver.close(); }
    }
    check();
    return { revision, launches:session.launchCount, ms:performance.now()-start };
  } catch (error) {
    check();
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort",abort);
    await (closing ?? session.close());
  }
}

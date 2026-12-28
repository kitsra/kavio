import { evaluateCaptionLayer, isLayerActive } from "@kitsra/kavio-core";
import type { KavioDocument } from "@kitsra/kavio-schema";
import type { BrowserDriver, BrowserFrameCapture } from "@kitsra/kavio-render-worker";

// Used only on the built-in overlay harness. FFmpeg owns moving video planes.
// Keep one PNG and let the existing bounded queue deliver every output frame.
export function captionCache(driver: BrowserDriver, view: KavioDocument) {
  const overlays = view.layers.filter(l => l.type !== "video");
  if (view.tracks?.length || !view.layers.some(l => l.type === "video") ||
      overlays.some(l => l.type !== "caption" || l.source.kind !== "inline" || l.keyframes ||
        l.transitionIn || l.transitionOut || l.mask || l.effects?.length)) return;
  const captions = overlays.filter(l => l.type === "caption");
  let previous: BrowserFrameCapture | undefined;
  let previousKey = "";
  const stats = { reused:0 };
  const cached: BrowserDriver = {
    open: (document, options) => driver.open(document,options),
    close: () => driver.close(),
    async renderFrame(frame, options) {
      const key = JSON.stringify(captions.map(layer => {
        if (!isLayerActive(layer,frame)) return null;
        const caption = evaluateCaptionLayer(layer,frame);
        return caption.highlightMode==="word"
          ? [caption.cueIndex,caption.words.map(w=>w.active)] : [caption.cueIndex];
      }));
      if (previous && previousKey === key && previous.omitBackground === (options?.omitBackground ?? true)) {
        stats.reused++;
        return {...previous,frame,timing:{evaluateMs:0,screenshotMs:0}};
      }
      previous = await driver.renderFrame(frame,options);
      previousKey = key;
      return previous;
    }
  };
  return {driver:cached,stats};
}

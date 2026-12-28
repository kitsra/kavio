import { cropInteriorSamples } from "./crop-samples.js";
import type { EvaluatedCaptionState, EvaluatedLayer } from "@kitsra/kavio-core";
import { captionWordGaps, parsePaintColor, captionHeightPlan, DEFAULT_CAPTION_HIGHLIGHT_MODE, resolveProceduralMask, type ProceduralMaskPlan, wrapCaptionText, orderedLayerEffects, videoSourceFrame, compileTransitionOverlapWindows, defaultTextMotionSplit, evaluateLayer, createSubjectCropEvaluator, evaluateTransitionSeries, getCanvasDimensions, isLayerActive, resolveLayout, splitTextMotionFragments, textMotionFragmentProgress, textMotionFragmentPaint, textMotionSweep, textMotionOrderIndex, textMotionDelayFrame, renderTextMotionFragmentText } from "@kitsra/kavio-core";
import { type KavioCaptionStyle, type KavioShapeGradient, isCircleSize, isShapeGradient, blendModes, parseCssFontFamilyStack, transitionTypes, type KavioDocument, type KavioLayer, type KavioTransitionType } from "@kitsra/kavio-schema";
import { isAbsolute } from "node:path";
import { renderError } from "./errors.js";

export const NATIVE_PROTOCOL = 2;
export const nativeTransitionTypes: readonly KavioTransitionType[] = transitionTypes;
export const NATIVE_FILMCRAFT_REVISION = "f03e21556d8e3a7155b91892d958debd5255d7af";
export type NativeEffects = Pick<EvaluatedLayer, "reveal" | "revealShape" | "revealPattern" | "transform"> & {
  blend?: NonNullable<KavioLayer["blendMode"]>;
  blur?: number;
  grayscale?: number;
  wash?: { color: number[]; opacity: number };
  brightness?: number;
  contrast?: number;
  saturate?: number;
  tint?: number[];
  mask?: ({ shape: "rect" | "circle" | "diamond" } | ProceduralMaskPlan
    | {shape: "asset"; path: string; mode: "alpha" | "luminance"}) & { opacity: number; invert: boolean };
};
export interface NativeState {
  frame: number; x: number; y: number; scale: number; rotation: number; opacity: number;
  effects?: NativeEffects;
}
interface CaptionSample {
  boxHeight?: number;
  frame: number;
  text: string;
  highlights: [number, number][];
  color: number[];
  scale?: number;
  visible?: [number, number][];
  sweep?: [number, number][];
  motion?: Array<{range: [number, number]; x: number; y: number; opacity: number}>;
}
interface NativeGradient {
  radial: boolean;
  angle: number;
  stops: Array<{ offset: number; color: number[] }>;
}

function nativeGradient(paint: KavioShapeGradient): NativeGradient {
  return {
    radial: paint.kind === "radial",
    angle: paint.kind === "linear" ? paint.angle ?? 180 : 0,
    stops: paint.stops.map(stop => ({ offset: stop.offset, color: color(stop.color) }))
  };
}

export type NativeContent =
  | { kind: "rect"; color: number[]; gradient?: NativeGradient; radius?: number; stroke?: { color: number[]; width: number } }
  | { kind: "video"; path: string; fit: string; fps: number; offset_frames: number; playback_rate: number; trim_end_frames?: number; looped?: true; reverse_frames?: number; crop?: { x: number; y: number; samples?: Array<{ frame: number; x: number; y: number }> } }
  | { kind: "image"; path: string; fit: string }
  | { kind: "text"; text: string; captions?: CaptionSample[]; family: string; style: string; size: number; color: number[]; align: string; gradient?: NativeGradient; rtl?: boolean; line_height: number | null; letter_spacing: number; wrap?: boolean; max_lines?: number; max_chars_per_line?: number; font_path?: string; font_weight?: number; font_italic?: boolean; font_fallbacks?: Array<{ family: string; style: string; font_path?: string; font_weight?: number; font_italic?: boolean }>; background?: number[]; padding?: number; stroke?: { color: number[]; width: number }; shadow?: { color: number[]; x: number; y: number; blur: number } };
export interface NativeLayer {
  id: string; width: number; height: number; anchor: number[]; start: number; end: number;
  content: NativeContent; states: NativeState[];
}
export interface NativeScene { protocol: number; width: number; height: number; frames: number; background: number[]; layers: NativeLayer[] }
export type NativeRenderSupport = { ok: true } | { ok: false; reason: string; path: string; code: "RENDER_FAILED" | "ASSET_UNSUPPORTED" };

/** Fail closed: schema validity alone does not establish native render support. */
export function getNativeRenderSupport(doc: KavioDocument): NativeRenderSupport {
  const fail = (reason: string, path: string): NativeRenderSupport => ({ ok: false, reason, path, code: "ASSET_UNSUPPORTED" });
  if (doc.composition.colorSpace !== undefined && doc.composition.colorSpace !== "srgb") return fail("Native prototype supports sRGB only.", "composition.colorSpace");
  if (!["mp4", "webm", "mov", "png", "png-sequence"].includes(doc.exports[0]?.format ?? "")) return fail("Native rendering requires MP4, WebM, MOV, PNG or a PNG sequence.", "exports.0.format");
  let surfaceBytes = 0;
  const variableBoxes = new Set<string>();
  let matteBytes = 0;
  let textMotionBytes = 0;
  let videos = 0;
  const bg = doc.exports[0]?.background ?? doc.composition.background ?? "#000000";
  if (!isNativeColor(bg) || color(bg)[3] !== 255) return fail("Native rendering requires an opaque hex or RGB background.", "composition.background");
  for (const [index, l] of doc.layers.entries()) {
    const path = `layers.${index}`;
    if (l.blendMode !== undefined && !blendModes.includes(l.blendMode)) return fail("Unknown native blend mode.",`${path}.blendMode`);
    const nativeMask = compileLayerMask(doc, l.mask);
    if (nativeMask instanceof Error) return fail(nativeMask.message, `${path}.mask`);
    const layerEffects = nativeLayerEffects(l);
    if (layerEffects instanceof Error) return fail(layerEffects.message, `${path}.effects`);
    for (const key of ["transitionIn", "transitionOut"] as const) {
      const t = l[key];
      if (t && !nativeTransitionTypes.includes(t.type)) return fail(`Native rendering does not support ${t.type}.`, `${path}.${key}.type`);
      if (t?.color !== undefined && !isNativeColor(t.color)) return fail("Native transition washes require a hex color, rgb(), rgba() or transparent.", `${path}.${key}.color`);
      if ((t?.amount ?? t?.intensity ?? 0) > 48 && ["blurDissolve", "radialBlur", "zoomBlur", "cameraWhip"].includes(t?.type ?? "")) return fail("Native transition blur is limited to 48 pixels.", `${path}.${key}.amount`);
    }
    const size = resolveLayout(l, getCanvasDimensions(doc.composition)).size;
    if (l.type === "caption" && size.height === null) {
      const plan = captionHeightPlan(l);
      if (plan) {
        variableBoxes.add(l.id);
        if (l.mask || l.transitionIn || l.transitionOut || layerEffects.blur) {
          return fail("Set an explicit caption height for masks, blur or transitions.", path + ".size.height");
        }
        size.height = plan.maxHeight;
      }
    }
    if (size.width === null || size.height === null || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width < 1 || size.height < 1 || size.width > 3840 || size.height > 2160) {
      return fail("Native prototype requires explicit positive integer layer dimensions within 3840×2160.", `${path}.size`);
    }
    if (nativeMask?.shape === "asset") {
      matteBytes += size.width * size.height;
      if (matteBytes > 64 * 1024 * 1024) return fail("Native image masks exceed 64 MiB.", path+".mask");
    }
    surfaceBytes += size.width * size.height * 4;
    if (surfaceBytes > 256 * 1024 * 1024) {
      return { ok: false, reason: "Native surfaces exceed 256 MiB.", path: "layers", code: "RENDER_FAILED" };
    }
    if (l.type === "shape") {
      if (l.gradient !== undefined && !isShapeGradient(l.gradient)) return fail("Invalid shape gradient.", `${path}.gradient`);
      if ((l.shape !== "rect" && l.shape !== "circle") || !isNativeColor(l.fill ?? "#0000")) return fail("Native shapes support rectangles and circles with hex, rgb(), rgba() or transparent fill.", path);
      if (l.shape === "circle" && !isCircleSize(l.size)) return fail("A circle needs equal positive pixel width and height.", `${path}.size`);
      if (l.shape === "circle" && l.radius !== undefined) return fail("A circle derives its radius from size. Remove radius.", `${path}.radius`);
      if (!Number.isFinite(l.radius ?? 0) || (l.radius ?? 0) < 0 || (l.radius ?? 0) > 4096) return fail("Native shape radius must be finite and between 0 and 4096 pixels.", `${path}.radius`);
      if (l.stroke && (!isNativeColor(l.stroke.color) || !Number.isFinite(l.stroke.width) || l.stroke.width < 0 || l.stroke.width > Math.min(size.width, size.height) / 2)) return fail("Native shape stroke must use a supported color and fit inside its rectangle.", `${path}.stroke`);
    } else if (l.type === "video") {
      if (++videos > 8) return fail("Native rendering allows at most eight video decoders.", path);
      const asset = doc.assets[l.asset];
      if (asset?.type !== "video" || !isAbsolute(asset.src)) return fail("Native video requires a local absolute path.", `${path}.asset`);
      if (!["none", "cover", "contain", "fill"].includes(l.fit ?? "cover")) return fail("Unknown native video fit.", `${path}.fit`);
      if (l.crop !== undefined && l.crop?.mode !== "center" && l.crop?.mode !== "subject") {
        return fail("Expected center or subject crop mode.", `${path}.crop.mode`);
      }
      if (l.crop?.mode === "subject" && ![l.crop.x ?? 0.5, l.crop.y ?? 0.5].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
        return fail("Native subject crop coordinates must be finite values from 0 through 1.", `${path}.crop`);
      }
      if (l.crop?.mode === "subject" && (l.crop.keyframes?.length ?? 0) > 8192) {
        return fail("Native subject crop supports at most 8192 keyframes.", `${path}.crop.keyframes`);
      }
      if (l.crop?.mode === "subject" && nativeCropSampleCount(l) > 8192) {
        return fail("Native subject crop plan exceeds 8192 samples; reduce nonlinear keyframe spans.", `${path}.crop.keyframes`);
      }
      if (asset.loop && asset.trimEndFrames == null && (asset.trimStartFrames ?? 0) + (l.offsetFrames ?? 0) > 0 && l.playbackRate !== 0)
        return fail("Video loops with a source offset require an exclusive trimEndFrames.", `assets.${l.asset}.trimEndFrames`);
      if (asset.loop && asset.trimEndFrames != null && asset.trimEndFrames > 216_001)
        return fail("Native video loops require trimEndFrames up to 216001.", `assets.${l.asset}.trimEndFrames`);
      if (asset.trimEndFrames != null && (!Number.isSafeInteger(asset.trimEndFrames) ||
          asset.trimEndFrames <= (asset.trimStartFrames ?? 0) + (l.offsetFrames ?? 0)))
        return fail("Video trim end must be after the combined source start and layer offset.", `assets.${l.asset}.trimEndFrames`);
      if (!Number.isSafeInteger((asset.trimStartFrames ?? 0) + (l.offsetFrames ?? 0))) return fail("Unsafe source frame offset.", `${path}.offsetFrames`);
      if (!Number.isFinite(l.playbackRate ?? 1) || (l.playbackRate ?? 1) < 0) return fail("Native video requires a non-negative playback rate.", `${path}.playbackRate`);
      if ((l.playbackRate ?? 1) > 16 || videoSourceFrame(l, l.reverse ? 0 : l.durationFrames - 1, asset.trimStartFrames, asset.trimEndFrames) > 216_000 ||
          (l.reverse && l.durationFrames > 216_000)) {
        return fail("Native video allows up to 16× speed and source frame 216000.", path);
      }
    } else if (l.type === "image") {
      const asset = doc.assets[l.asset];
      if (asset?.type !== "image" || !isAbsolute(asset.src)) return fail("Native images require a local absolute image path.", `${path}.asset`);
      if (!["none", "cover", "contain", "fill"].includes(l.fit ?? "cover")) return fail("Unknown native image fit.", `${path}.fit`);
    } else {
      if (l.type === "caption") {
        if (l.source.kind !== "inline") return fail("Resolve captions to inline cues before native rendering.", `${path}.source`);
        const highlight = l.style?.highlight;
        if (l.style?.maxCharsPerLine !== undefined && (!Number.isSafeInteger(l.style.maxCharsPerLine) || l.style.maxCharsPerLine < 1))
          return fail("Expected a positive caption character limit.", `${path}.style.maxCharsPerLine`);
        if ((highlight?.scale !== undefined && (!Number.isFinite(highlight.scale) || highlight.scale < 0 || highlight.scale > 4)) || (highlight?.color !== undefined && !isNativeColor(highlight.color))) {
          return fail("Native captions support hex or RGB highlighting with scale 0 through 4.", `${path}.style`);
        }
      }
      const s = l.style;
      if (s?.gradient !== undefined && !isShapeGradient(s.gradient))
        return fail("Invalid text gradient.", `${path}.style.gradient`);
      if (s?.direction !== undefined && s.direction !== "ltr" && s.direction !== "rtl")
        return fail("Expected ltr or rtl text direction.", `${path}.style.direction`);
      const family = s?.fontFamily;
      if (family === undefined) return fail("Native text requires an explicit fontFamily.", `${path}.style.fontFamily`);
      if (nativeFontRequest(s) === undefined) return fail("Native text supports normal/italic and weights 100 through 900 in 100-point steps.", `${path}.style`);
      const fontStack = nativeFontStack(doc, l);
      if (fontStack instanceof Error) return fail(fontStack.message, `${path}.style.fontFamily`);
      if (s?.maxLines !== undefined && (!Number.isSafeInteger(s.maxLines) || s.maxLines < 0))
        return fail("Expected a non-negative line limit.", `${path}.style.maxLines`);
      if (l.type === "text" && l.textMotion && !["typeOn", "scramble", "cascade", "trackingIn", "highlightSweep"].includes(l.textMotion.type)) return fail("Native text supports typeOn, scramble, cascade, trackingIn, highlightSweep, wrapped or explicitly broken lines, and optional background, padding, stroke and shadow; other text motion is unsupported.", path);
      if ((s?.background !== undefined && !isNativeColor(s.background)) || (s?.padding ?? 0) > 512 || (s?.padding ?? 0) * 2 >= Math.min(size.width, size.height)) return fail("Native text background or padding exceeds renderer limits.", `${path}.style`);
      if ((s?.stroke && (!isNativeColor(s.stroke.color) || s.stroke.width > 64)) || (s?.shadow && (!isNativeColor(s.shadow.color) || s.shadow.blur > 64 || Math.abs(s.shadow.x) > 512 || Math.abs(s.shadow.y) > 512))) return fail("Native text stroke or shadow exceeds renderer limits.", `${path}.style`);
      if (!isNativeColor(s?.color ?? "#000000") || (s?.fontSize ?? 16) > 512 || (s?.fontSize ?? 16) < 1 || (l.type === "text" && l.text.length > 16_384) || Math.abs(s?.letterSpacing ?? 0) > 512 || (s?.lineHeight !== undefined && (s.lineHeight < 0.5 || s.lineHeight > 10))) return fail("Native text color or typography exceeds prototype limits.", `${path}.style`);
      if (l.type === "text" && (l.textMotion?.type === "cascade" || l.textMotion?.type === "trackingIn" || l.textMotion?.type === "highlightSweep")) {
        const plan = fragmentMotion(l, Math.min(l.durationFrames, doc.composition.durationFrames - l.startFrame), false);
        if (typeof plan === "string") return fail(plan, path + ".textMotion");
        textMotionBytes += plan.bytes;
        if (textMotionBytes > 16 * 1024 * 1024) return fail("Native text motion exceeds 16 MiB per scene.", path + ".textMotion");
      }
      if (l.type === "text" && l.textMotion?.type === "scramble") {
        const plan = scramblePlan(l);
        textMotionBytes += plan.bytes;
        if (plan.frames > 16_384 || plan.textBytes > 16_384 || textMotionBytes > 16 * 1024 * 1024)
          return fail("Native scramble exceeds 16,384 samples, 16 KiB per text or 16 MiB per scene.", path + ".textMotion");
      }
    }
  }
  const used = new Set<string>();
  for (const [trackIndex, track] of (doc.tracks ?? []).entries()) {
    for (const [clipIndex, clip] of track.clips.entries()) {
      const layer = doc.layers.find(l => l.id === clip.layerId);
      if (!layer || used.has(clip.layerId) || clip.startFrame !== layer.startFrame || clip.durationFrames !== layer.durationFrames) {
        return fail("Native tracks require one clip per layer with matching layer timing.", `tracks.${trackIndex}.clips.${clipIndex}`);
      }
      // A paired video decoder advances on the unchanged layer clock.
      // Transition windows can change paint, never extend the decode range.
      if (clip.transitionFromPrevious) {
        const previous = track.clips[clipIndex - 1];
        const duration = clip.transitionFromPrevious.timing.durationFrames;
        if (!previous || clip.startFrame < previous.startFrame || duration > clip.durationFrames ||
            clip.startFrame + duration > previous.startFrame + previous.durationFrames)
          return fail("Native transitions need overlapping clips in timeline order.", `tracks.${trackIndex}.clips.${clipIndex}`);
      }
      used.add(clip.layerId);
    }
  }
  for (const w of compileTransitionOverlapWindows(doc.tracks)) {
    if (variableBoxes.has(w.previousLayerId) || variableBoxes.has(w.nextLayerId))
      return fail("Set an explicit caption height for track transitions.", "tracks");
    if (["blurDissolve","radialBlur","zoomBlur","cameraWhip"].includes(w.transition.type) &&
        doc.layers.some(layer => (layer.id === w.previousLayerId || layer.id === w.nextLayerId) && layer.effects?.some(e => e.type === "blur")))
      return fail("Native layer blur cannot be combined with a blur track transition.", "tracks");
    if (!nativeTransitionTypes.includes(w.transition.type)) return fail(`Native rendering does not support ${w.transition.type}.`, "tracks");
    if (w.transition.color !== undefined && !isNativeColor(w.transition.color)) return fail("Native transition washes require a hex color, rgb(), rgba() or transparent.", "tracks");
    if ((w.transition.amount ?? w.transition.intensity ?? 0) > 48 && ["blurDissolve", "radialBlur", "zoomBlur", "cameraWhip"].includes(w.transition.type)) return fail("Native transition blur is limited to 48 pixels.", "tracks");
  }
  return { ok: true };
}

// Keep diagnostic positions outside the versioned scene wire format. Layers
// are filtered by visibility and then sorted into paint order for rendering.
const sourceIndices = new WeakMap<NativeLayer,number>();
export function nativeLayerInputIndex(layer: NativeLayer, paintIndex: number): number {
  return sourceIndices.get(layer) ?? paintIndex;
}

/** Compile existing Kavio evaluation once, keeping easing/transition semantics
 * shared with browser preview. Only changed states are retained and transmitted. */
export function compileNativeScene(doc: KavioDocument): NativeScene {
  const support = getNativeRenderSupport(doc);
  if (!support.ok) throw renderError({ code: support.code, stage: "render", path: support.path, message: support.reason, hint: "Use browser-overlay for features outside the native prototype." });
  const dims = getCanvasDimensions(doc.composition);
  const captionBoxes = new Map<string, NonNullable<ReturnType<typeof captionHeightPlan>>>();
  const layers = doc.layers.map((l): NativeLayer => {
    const layout = resolveLayout(l, dims);
    const width = layout.size.width!;
    if (l.type === "caption" && layout.size.height === null) {
      const plan = captionHeightPlan(l)!;
      captionBoxes.set(l.id, plan);
      layout.size.height = plan.maxHeight;
    }
    const height = layout.size.height!;
    return { id: l.id, width, height, anchor: [layout.anchor.x, layout.anchor.y], start: l.startFrame,
      end: Math.min(doc.composition.durationFrames, l.startFrame + l.durationFrames), content: content(doc, l, width), states: [] };
  });
  layers.forEach((layer,index)=>sourceIndices.set(layer,index));
  const byId = new Map(layers.map(l => [l.id, l]));
  const masks = new Map(doc.layers.map(layer => [layer.id, compileLayerMask(doc, layer.mask)]));
  const staticEffects = new Map(doc.layers.map(layer => [layer.id, nativeLayerEffects(layer)]));
  const windows = compileTransitionOverlapWindows(doc.tracks);
  const transitionLayers = new Set(windows.flatMap(w => [w.previousLayerId, w.nextLayerId]));
  // Static transforms require one evaluation. Inline captions also change
  // at cue and highlighted word boundaries. Core resolves overlaps and gaps.
  const scheduled = new Map<number, KavioLayer[]>();
  const dynamic: KavioLayer[] = [];
  let scheduledCount = 0;
  for (const layer of doc.layers) {
    if (layer.transitionIn || layer.transitionOut || layer.keyframes || transitionLayers.has(layer.id)) {
      dynamic.push(layer);
      continue;
    }
    const boundaries = new Set([0]);
    if (layer.type === "caption" && layer.source.kind === "inline") {
      for (const cue of layer.source.cues) {
        boundaries.add(cue.startFrame);
        boundaries.add(cue.endFrame);
        if ((layer.style?.highlight?.mode ?? DEFAULT_CAPTION_HIGHLIGHT_MODE) === "word") {
          for (const word of cue.words ?? []) {
            boundaries.add(word.startFrame);
            boundaries.add(word.endFrame);
          }
        }
      }
    }
    for (const local of boundaries) {
      const frame = layer.startFrame + local;
      if (local < 0 || local >= layer.durationFrames || frame >= doc.composition.durationFrames) continue;
      if (++scheduledCount > 200_000) throw budgetError("Native scene exceeds the caption scheduling budget.");
      const group = scheduled.get(frame) ?? [];
      group.push(layer);
      scheduled.set(frame, group);
    }
  }
  let samples = 0;
  // Mirror browser overlap evaluation, including clips extended into an overlap.
  for (let frame = 0; frame < doc.composition.durationFrames; frame += 1) {
    const overlapStates = windows.length ? new Map(evaluateTransitionSeries(doc, frame, dims)
      .flatMap(w => [[w.previous.layerId, w.previous.layer], [w.next.layerId, w.next.layer]] as const)) : undefined;
    const starting = scheduled.get(frame);
    if (!starting && !dynamic.length) continue;
    for (const layer of starting ? dynamic.concat(starting) : dynamic) {
      const overlap = overlapStates?.get(layer.id);
      if (!overlap && !isLayerActive(layer, frame)) continue;
      const evaluated = overlap ?? evaluateLayer(layer, frame, dims);
      const compiled = byId.get(layer.id)!;
      const layerEffects = staticEffects.get(layer.id);
      if (layerEffects instanceof Error) throw budgetError(layerEffects.message);
      let anchorShift = 0;
      if (layer.type === "caption" && compiled.content.kind === "text" && evaluated.caption) {
        const sample = captionSample(evaluated.caption, frame, layer.style);
        const boxes = captionBoxes.get(layer.id);
        if (boxes) {
          const index = evaluated.caption.cueIndex;
          sample.boxHeight = index === null ? boxes.gapHeight : boxes.heights[index]!;
          anchorShift = (compiled.height - sample.boxHeight) * compiled.anchor[1]! * evaluated.scale;
        }
        const captions = compiled.content.captions!;
        const last = captions.at(-1);
        if (!last || last.boxHeight !== sample.boxHeight || last.text !== sample.text || JSON.stringify(last.highlights) !== JSON.stringify(sample.highlights)) {
          captions.push(sample);
          if (++samples > 100_000) throw budgetError("Native caption plan exceeds the state budget.");
        }
      }
      compiled.start = Math.min(compiled.start, frame);
      compiled.end = Math.max(compiled.end, frame + 1);
      const state: NativeState = { frame, x: evaluated.position.x, y: evaluated.position.y, scale: evaluated.scale, rotation: evaluated.rotation, opacity: evaluated.opacity };
      // Transparent rows follow the current box. Rotate its anchor correction
      // with the layer so the retained surface pivots around the visible box.
      if (anchorShift) {
        const radians = state.rotation * Math.PI / 180;
        state.x -= Math.sin(radians) * anchorShift;
        state.y += Math.cos(radians) * anchorShift;
      }
      const effects: NonNullable<NativeState["effects"]> = {};
      Object.assign(effects, layerEffects);
      if (layer.blendMode && layer.blendMode !== "normal") effects.blend = layer.blendMode;
      const nativeMask = masks.get(layer.id);
      if (nativeMask instanceof Error) throw budgetError(nativeMask.message);
      if (nativeMask) effects.mask = nativeMask;
      for (const key of ["reveal", "revealShape", "revealPattern", "transform"] as const) {
        if (evaluated[key]) Object.assign(effects, { [key]: evaluated[key] });
      }
      if (evaluated.filter?.grayscale) effects.grayscale = evaluated.filter.grayscale;
      if (evaluated.filter?.blur) effects.blur = evaluated.filter.blur;
      if (evaluated.wash) effects.wash = { color: color(evaluated.wash.color), opacity: evaluated.wash.opacity };
      if (Object.keys(effects).length) state.effects = effects;
      const previous = compiled.states.at(-1);
      if (!previous || previous.x !== state.x || previous.y !== state.y || previous.scale !== state.scale || previous.rotation !== state.rotation || previous.opacity !== state.opacity || JSON.stringify(previous.effects) !== JSON.stringify(state.effects)) {
        compiled.states.push(state);
        if (++samples > 100_000) throw budgetError("Native animation plan exceeds 100,000 changed states.");
      }
    }
  }
  const order = new Map(doc.layers.map((l, i) => [l.id, l.z ?? i]));
  return { protocol: NATIVE_PROTOCOL, width: dims.width, height: dims.height, frames: doc.composition.durationFrames,
    background: color(doc.exports[0]?.background ?? doc.composition.background ?? "#000000"),
    layers: layers.filter(l => l.states.length > 0).sort((a, b) => order.get(a.id)! - order.get(b.id)!) };
}

/** Native CPU filters intentionally have one canonical order and one instance
 * per type. This avoids silently changing an author-specified effect stack. */
function nativeLayerEffects(layer: KavioLayer): Pick<NativeEffects, "blur" | "brightness" | "contrast" | "saturate" | "tint"> | Error {
  const compiled: Pick<NativeEffects, "blur" | "brightness" | "contrast" | "saturate" | "tint"> = {};
  for (const effect of orderedLayerEffects(layer.effects ?? [])) {
    if (effect.type in compiled) return new Error(`Native rendering accepts at most one ${effect.type} effect per layer.`);
    switch (effect.type) {
      case "blur":
        if (!Number.isFinite(effect.radius) || effect.radius < 0 || effect.radius > 48) return new Error("Native blur is limited to 0 through 48 pixels.");
        if (hasTransitionBlur(layer)) return new Error("Native layer blur cannot be combined with a blur transition.");
        compiled.blur = effect.radius;
        break;
      case "brightness":
      case "contrast":
      case "saturate":
        if (!Number.isFinite(effect.value) || effect.value < 0 || effect.value > 4) return new Error(`Native ${effect.type} is limited to 0 through 4.`);
        compiled[effect.type] = effect.value;
        break;
      case "tint":
        if (!isNativeColor(effect.color)) return new Error("Native tint requires a hex color, rgb(), rgba() or transparent.");
        compiled.tint = color(effect.color);
        break;
      default:
        return new Error(`Native rendering does not support ${String((effect as { type: unknown }).type)}.`);
    }
  }
  return compiled;
}

function hasTransitionBlur(layer: KavioLayer): boolean {
  return [layer.transitionIn, layer.transitionOut].some(transition => transition != null && ["blurDissolve", "radialBlur", "zoomBlur", "cameraWhip"].includes(transition.type));
}

function compileLayerMask(doc: KavioDocument, mask: KavioLayer["mask"]): NativeEffects["mask"] | Error | undefined {
  if (!mask) return undefined;
  const {source, opacity = 1, invert = false} = mask;
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1 || typeof invert !== "boolean") {
    return new Error("Native mask requires opacity between 0 and 1 and a boolean invert flag.");
  }
  if (source.kind === "shape" && ["rect", "circle", "diamond"].includes(source.shape)) {
    return {shape: source.shape, opacity, invert};
  }
  if (source.kind === "asset") {
    const asset = doc.assets[source.asset];
    const mode = source.mode ?? "alpha";
    if (asset?.type !== "image" || !isAbsolute(asset.src) || !["alpha", "luminance"].includes(mode))
      return new Error("Native image masks require a local absolute image path and alpha or luminance sampling.");
    return {shape:"asset",path:asset.src,mode,invert,opacity};
  }
  if (source.kind !== "procedural") return new Error("Invalid native mask source.");
  const {type, seed, softness = 0.12, direction = "right", frequency = 8} = source;
  if (!["linearGradient", "radialGradient", "scanlines"].includes(type)
      || !Number.isInteger(seed) || seed < 0 || !Number.isFinite(softness) || softness < 0 || softness > 1
      || !["up", "down", "left", "right"].includes(direction)
      || !Number.isFinite(frequency) || frequency < 1 || frequency > 256) {
    return new Error("Invalid procedural mask type, seed, direction, softness or frequency.");
  }
  return {...resolveProceduralMask(source), opacity, invert};
}

function content(doc: KavioDocument, l: KavioLayer, width: number): NativeContent {
  if (l.type === "shape") return { kind: "rect", color: color(l.fill ?? "#0000"),
    ...(l.gradient && { gradient: nativeGradient(l.gradient) }),
    ...(l.shape === "circle" ? { radius: width / 2 } : l.radius ? { radius: l.radius } : {}), ...(l.stroke ? { stroke: { color: color(l.stroke.color), width: l.stroke.width } } : {}) };
  if (l.type === "video") {
    const asset = doc.assets[l.asset];
    if (asset?.type !== "video") throw budgetError("Missing video asset.");
    const crop = nativeVideoCrop(l);
    return { kind: "video", path: asset.src, fit: l.fit ?? "cover", fps: doc.exports[0]?.fps ?? doc.composition.fps,
      offset_frames: (asset.trimStartFrames ?? 0) + (l.offsetFrames ?? 0), playback_rate: l.playbackRate ?? 1,
      ...(asset.trimEndFrames != null && { trim_end_frames: asset.trimEndFrames }),
      ...(asset.loop && l.playbackRate !== 0 && { looped:true as const }),
      ...(l.reverse && { reverse_frames: l.durationFrames }),
      ...(crop && { crop }) };
  }
  if (l.type === "image") return { kind: "image", path: doc.assets[l.asset]!.src, fit: l.fit ?? "cover" };
  if (l.type !== "text" && l.type !== "caption") throw budgetError("Unsupported native content.");
  const s = l.style;
  const request = nativeFontRequest(s);
  if (request === undefined) throw budgetError("Unsupported native font request.");
  const fontStack = nativeFontStack(doc, l);
  if (fontStack instanceof Error) throw budgetError(fontStack.message);
  const [primary, ...fallbacks] = fontStack;
  if (primary === undefined) throw budgetError("Native text requires a font family.");
  const style = nativeFontStyleName(request.weight);
  let textPayload: {text:string; captions?: CaptionSample[]};
  if (l.type === "caption") textPayload = {text:"", captions:[]};
  else if (l.textMotion?.type === "cascade" || l.textMotion?.type === "trackingIn" || l.textMotion?.type === "highlightSweep") {
    const plan = fragmentMotion(l, Math.min(l.durationFrames, doc.composition.durationFrames - l.startFrame), true);
    if (typeof plan === "string") throw budgetError(plan);
    textPayload = {text:l.text, captions:plan.samples};
  } else if (l.textMotion?.type === "typeOn") textPayload = {text:l.text, captions:typeOnSamples(l)};
  else if (l.textMotion?.type === "scramble") textPayload = {text:l.text, captions:scrambleSamples(l)};
  else textPayload = {text:l.text};
  const nativeStyle = request.italic ? `${style} Italic` : style;
  return { kind: "text", ...textPayload, family: primary.family, style: nativeStyle,
    ...(s?.gradient && { gradient: nativeGradient(s.gradient) }),
    ...(s?.maxLines && { max_lines: Math.min(s.maxLines, 16384) }),
    ...(l.type === "caption" && l.style?.maxCharsPerLine && { max_chars_per_line: Math.min(l.style.maxCharsPerLine, 16384) }),
    ...(s?.direction !== undefined && { rtl: s.direction === "rtl" }),
    size: s?.fontSize ?? 16, color: color(s?.color ?? "#000000"), align: s?.align ?? "left", line_height: s?.lineHeight ?? null, letter_spacing: s?.letterSpacing ?? 0, ...(s?.wrap === false && {wrap:false}), ...(s?.background ? { background: color(s.background) } : {}), ...(s?.padding ? { padding: s.padding } : {}),
    ...(primary.asset ? { font_path: primary.asset.src, font_weight: request.weight, font_italic: request.italic } : {}),
    ...(fallbacks.length ? { font_fallbacks: fallbacks.map(fallback => ({ family: fallback.family, style: nativeStyle, ...(fallback.asset ? { font_path: fallback.asset.src, font_weight: request.weight, font_italic: request.italic } : {}) })) } : {}),
    ...(s?.stroke ? { stroke: { color: color(s.stroke.color), width: s.stroke.width } } : {}), ...(s?.shadow ? { shadow: { color: color(s.shadow.color), x: s.shadow.x, y: s.shadow.y, blur: s.shadow.blur } } : {}) };
}

/** Crop metadata affects cover only. Animated focus is compiled from the core
 * evaluator into endpoint/key samples so Rust can reframe held source pixels. */
function nativeVideoCrop(layer: Extract<KavioLayer, { type: "video" }>): { x: number; y: number; samples?: Array<{ frame: number; x: number; y: number }> } | undefined {
  if ((layer.fit ?? "cover") !== "cover" || layer.crop?.mode !== "subject") return undefined;
  const focusAt = createSubjectCropEvaluator(layer.crop);
  const first = focusAt(0);
  if ((layer.crop.keyframes?.length ?? 0) === 0) return first;
  if (nativeCropSampleCount(layer) > 8192) throw budgetError("Native subject crop plan exceeds 8192 samples.");
  const samples = new Map<number, { frame: number; x: number; y: number }>();
  const keys = layer.crop.keyframes!;
  const frames = [0, ...keys.map(keyframe => keyframe.frame), layer.durationFrames - 1];
  for (let index = 1; index < keys.length; index += 1) {
    const previous = keys[index - 1]!, next = keys[index]!;
    const count = cropInteriorSamples(previous, next);
    for (let frame = next.frame - count; frame < next.frame; frame++) frames.push(frame);
  }
  for (const frame of frames) {
    const focus = focusAt(frame);
    samples.set(frame, { frame, x: focus.x, y: focus.y });
  }
  return { ...first, samples: [...samples.values()].sort((a, b) => a.frame - b.frame) };
}

function nativeCropSampleCount(layer: Extract<KavioLayer, { type: "video" }>): number {
  const keys = layer.crop?.mode === "subject" ? layer.crop.keyframes ?? [] : [];
  if (keys.length === 0) return 0;
  let count = new Set([0, layer.durationFrames - 1, ...keys.map(key => key.frame)]).size;
  for (let index = 1; index < keys.length; index += 1) {
    const previous = keys[index - 1]!, next = keys[index]!;
    count += cropInteriorSamples(previous, next);
    if (count > 8192) return count;
  }
  return count;
}

type TextLayer = Extract<KavioLayer, { type: "text" }>;

// Merge active intervals before generating text. Long idle holds and gaps
// between staggered fragments cost no sample storage or frame iteration.
function scramblePlan(layer: TextLayer) {
  const motion = layer.textMotion!;
  const fragments = splitTextMotionFragments(layer.text, motion.split ?? defaultTextMotionSplit(motion.type));
  const count = fragments.filter(f => f.animatable).length;
  const delays = Array.from({length:count}, (_,i) => textMotionDelayFrame(i,count,motion));
  const spans: [number,number][] = [[0,0]];
  for (const delay of [...delays].sort((a,b)=>a-b)) {
    if (delay >= layer.durationFrames) break;
    const end = Math.min(layer.durationFrames - 1, delay + Math.max(0,(motion.durationFrames ?? 12)-1));
    const previous = spans.at(-1)!;
    if (previous[1]+1 >= delay) previous[1] = Math.max(end,previous[1]);
    else spans.push([delay,end]);
  }
  const frames = spans.reduce((total,[a,b]) => total + b-a+1,0);
  const textBytes = utf8.encode(layer.text).length;
  return {fragments, count, delays, spans, frames, textBytes, bytes:frames*(textBytes*2+160)};
}

function scrambleSamples(layer: TextLayer): CaptionSample[] {
  const {fragments, count, delays, spans} = scramblePlan(layer);
  const samples: CaptionSample[] = [];
  const ink = color(layer.style?.color ?? "#000000");
  for (const [first,last] of spans) for (let local=first;local<=last;local++) {
    let index=0, byte=0, start=Infinity, end=0;
    const parts: string[] = [];
    for (const fragment of fragments) {
      const current = fragment.animatable ? index++ : -1;
      const text = current < 0 ? fragment.text : renderTextMotionFragmentText(
        fragment.text,current,local,layer.textMotion!,count);
      parts.push(text);
      const next = byte + utf8.encode(text).length;
      if (current >= 0 && local >= delays[current]!) {
        start = Math.min(start,byte);
        end = next;
      }
      byte = next;
      if (fragment.breakAfter) { parts.push("\n"); byte++; }
    }
    const text = parts.join("");
    const visible: [number,number][] = start < end ? [[start,end]] : [];
    const prev = samples.at(-1);
    if (prev?.text === text && prev.visible?.[0]?.[0] === visible[0]?.[0] &&
        prev.visible?.[0]?.[1] === visible[0]?.[1]) continue;
    samples.push({frame:layer.startFrame+local, text, highlights:[], color:ink, visible});
  }
  return samples;
}

// Sort once by animation order. A narrow sweep over long text only needs
// a binary search and a scan of the active band at each candidate frame.
function sweepMotion(layer: TextLayer, spans: Array<{start:number; end:number}>, length:number, emit:boolean) {
  const motion=layer.textMotion!;
  if (motion.color !== undefined && !isNativeColor(motion.color)) return "Native highlightSweep requires a hex color, rgb(), rgba() or transparent.";
  const ink=motion.color === undefined ? [255,214,0,140] : color(motion.color);
  const ordered=spans.map((span,i)=>({...span,order:textMotionOrderIndex(i,spans.length,motion.origin)}))
    .sort((a,b)=>a.order-b.order);
  const frames=Math.min(length,motion.durationFrames ?? 18);
  if (frames>16384) return "Native highlightSweep exceeds 16,384 candidate frames.";
  const size=utf8.encode(layer.text).length;
  if (size>16384) return "Native highlightSweep exceeds 16 KiB of UTF-8.";
  let bytes=size, previousStart=-1, previousEnd=-1;
  const samples: CaptionSample[]=[];
  for (let frame=0;frame<frames;frame++) {
    const {center,radius}=textMotionSweep(spans.length,frame,motion);
    let start=0, hi=ordered.length;
    while(start<hi) {
      const mid=(start+hi)>>>1;
      if (ordered[mid]!.order-center < -radius) start=mid+1;
      else hi=mid;
    }
    let end=start;
    while(end<ordered.length && ordered[end]!.order-center<=radius) {
      if (++end-start>128) return "Native highlightSweep exceeds 128 simultaneous fragments.";
    }
    if (previousStart===start && previousEnd===end) continue;
    previousStart=start;
    previousEnd=end;
    bytes+=160+16*(end-start);
    if (bytes>16*1024*1024) return "Native highlightSweep exceeds 16 MiB per scene.";
    if (!emit) continue;
    const sweep=ordered.slice(start,end).sort((a,b)=>a.start-b.start)
      .map(({start,end}):[number,number]=>[start,end]);
    samples.push({frame:layer.startFrame+frame,text:"",color:ink,highlights:[],visible:size ? [[0,size]] : [],sweep});
  }
  return {bytes,samples};
}

// Accumulate only active fragment intervals. A completed fragment stays in
// the visible span at its resting position without any further paint records.
// Source-order traversal keeps the UTF-8 byte ranges sorted for Rust.
function fragmentMotion(layer: TextLayer, length: number, emit: boolean) {
  const motion = layer.textMotion!;
  const split = motion.split ?? defaultTextMotionSplit(motion.type);
  const fragments = splitTextMotionFragments(layer.text, split);
  const spans = typeOnOffsets(layer.text, split, fragments).filter(f => f.animatable);
  if (motion.type === "highlightSweep") return sweepMotion(layer,spans,length,emit);
  const duration = motion.durationFrames ?? 12;
  const events = new Map<number, {left:number; right:number; count:number; paint:NonNullable<CaptionSample["motion"]>}>();
  let bytes = utf8.encode(layer.text).length;
  if (bytes > 16384) return "Native text motion exceeds 16 KiB of UTF-8.";
  function event(frame:number) {
    let entry = events.get(frame);
    if (!entry) {
      entry = {left:Infinity, right:0, count:0, paint:[]};
      events.set(frame,entry);
      bytes += 160;
    }
    return entry;
  }
  if (length > 0) event(0);
  for (const [index,span] of spans.entries()) {
    const delay = textMotionDelayFrame(index,spans.length,motion);
    if (delay >= length) continue;
    const first = event(delay);
    first.left = Math.min(first.left, span.start);
    first.right = Math.max(first.right, span.end);
    const end = Math.min(length - 1, delay + duration - 1);
    for (let frame=delay; frame<=end; frame++) {
      const current = event(frame);
      if (events.size > 16384) return "Native fragment motion exceeds 16,384 samples.";
      const progress = textMotionFragmentProgress(index,spans.length,frame,motion);
      if (progress === 1) continue;
      const paint = textMotionFragmentPaint(index,spans.length,progress,motion);
      if (![paint.x,paint.y,paint.opacity].every(Number.isFinite) || Math.max(Math.abs(paint.x),Math.abs(paint.y)) > 16384)
        return "Native fragment motion requires finite offsets within 16,384 pixels.";
      if (++current.count > 128) return "Native text motion exceeds 128 simultaneous moving fragments.";
      bytes += 112;
      if (bytes > 16*1024*1024) return "Native text motion exceeds 16 MiB per scene.";
      if (emit) current.paint.push({range:[span.start,span.end],...paint});
    }
  }
  const samples: CaptionSample[] = [];
  if (emit) {
    let left=Infinity, right=0;
    const ink=color(layer.style?.color ?? "#000000");
    for (const [local,entry] of [...events].sort(([a],[b])=>a-b)) {
      left=Math.min(left,entry.left);
      right=Math.max(right,entry.right);
      samples.push({frame:layer.startFrame+local, text:"", highlights:[], color:ink,
        visible:left<right ? [[left,right]] : [], ...(entry.paint.length && {motion:entry.paint})});
    }
  }
  return {bytes,samples};
}

function typeOnSamples(layer: Extract<KavioLayer, { type: "text" }>): CaptionSample[] {
  const motion = layer.textMotion!;
  const split = motion.split ?? defaultTextMotionSplit(motion.type);
  const fragments = splitTextMotionFragments(layer.text, split);
  const count = fragments.filter(fragment => fragment.animatable).length;
  const offsets = typeOnOffsets(layer.text, split, fragments);
  const events = new Map<number, { start: number; end: number }[]>();
  let index = 0;
  for (const fragment of offsets) {
    if (!fragment.animatable) continue;
    const delay = textMotionDelayFrame(index++, count, motion);
    if (delay < layer.durationFrames) {
      const event = events.get(delay);
      if (event) event.push(fragment);
      else events.set(delay, [fragment]);
    }
  }
  if (events.size > 16_384) throw budgetError("Native typeOn exceeds the 16384-sample limit.");
  // Check before allocating samples. 128 bytes is intentionally larger than
  // the JSON representation of an empty cue with one byte range, so this is a
  // conservative wire-payload budget rather than an optimistic estimate.
  if (utf8.encode(layer.text).length + events.size * 128 > 16 * 1024 * 1024) throw budgetError("Native typeOn plan exceeds the 16 MiB payload limit.");
  const samples: CaptionSample[] = [{ frame: layer.startFrame, text: "", highlights: [], color: color(layer.style?.color ?? "#000000"), visible: [] }];
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  for (const [delay, fragmentsAtDelay] of [...events.entries()].sort(([a], [b]) => a - b)) {
    for (const fragment of fragmentsAtDelay) {
      start = Math.min(start, fragment.start);
      end = Math.max(end, fragment.end);
    }
    const frame = layer.startFrame + delay;
    const visible: [number, number][] = start < end ? [[start, end]] : [];
    if (samples.at(-1)!.frame === frame) samples[samples.length - 1] = { ...samples.at(-1)!, visible };
    else samples.push({ frame, text: "", highlights: [], color: color(layer.style?.color ?? "#000000"), visible });
  }
  return samples;
}

function typeOnOffsets(text: string, split: ReturnType<typeof defaultTextMotionSplit>, fragments: ReturnType<typeof splitTextMotionFragments>): { start: number; end: number; animatable: boolean }[] {
  if (split !== "line") {
    let byte = 0;
    return fragments.map(fragment => {
      const end = byte + utf8.encode(fragment.text).length;
      const result = { start: byte, end, animatable: fragment.animatable };
      byte = end;
      return result;
    });
  }
  const offsets: { start: number; end: number; animatable: boolean }[] = [];
  let byte = 0;
  for (const part of text.split(/(\r\n?|\n)/u)) {
    const end = byte + utf8.encode(part).length;
    offsets.push({ start: byte, end, animatable: part !== "" && !/^(?:\r\n?|\n)$/u.test(part) });
    byte = end;
  }
  return offsets;
}

function nativeFontRequest(style: Extract<KavioLayer, { type: "text" | "caption" }> ["style"]): { weight: number; italic: boolean } | undefined {
  const value = String(style?.fontWeight ?? 400).toLowerCase();
  const weight = value === "normal" ? 400 : value === "bold" ? 700 : Number(value);
  const italic = style?.fontStyle ?? "normal";
  return Number.isInteger(weight) && weight >= 100 && weight <= 900 && weight % 100 === 0 && (italic === "normal" || italic === "italic") ? { weight, italic: italic === "italic" } : undefined;
}
const NATIVE_WEIGHT_NAMES = ["Thin", "ExtraLight", "Light", "Regular", "Medium", "SemiBold", "Bold", "ExtraBold", "Black"] as const;
function nativeFontStyleName(weight: number): string {
  return NATIVE_WEIGHT_NAMES[weight / 100 - 1]!;
}

type NativeFontAsset = Extract<KavioDocument["assets"][string], { type: "font" }>;
type NativeFontSelection = { family: string; asset?: NativeFontAsset };
const NATIVE_BUNDLED_FAMILIES = ["Inter", "JetBrains Mono", "Noto Serif"] as const;

/** Native faces are selected only by exact declared descriptors, in CSS order. */
function nativeFontStack(doc: KavioDocument, l: Extract<KavioLayer, { type: "text" | "caption" }>): NativeFontSelection[] | Error {
  const rawFamily = l.style?.fontFamily;
  const request = nativeFontRequest(l.style);
  if (rawFamily === undefined || request === undefined) return new Error("Native text requires an explicit supported font family, weight, and style.");
  const knownLiteral = Object.values(doc.assets).some((asset): asset is NativeFontAsset => asset.type === "font" && asset.family.toLowerCase() === rawFamily.toLowerCase())
    || NATIVE_BUNDLED_FAMILIES.some(family => family.toLowerCase() === rawFamily.toLowerCase());
  let families: string[];
  try { families = knownLiteral ? [rawFamily] : parseCssFontFamilyStack(rawFamily); }
  catch (error) { return new Error(error instanceof Error ? error.message : "Native fontFamily is invalid."); }
  if (families.length > 16) return new Error("Native text supports at most 16 declared fallback faces.");
  const seen = new Set<string>();
  const selections: NativeFontSelection[] = [];
  for (const family of families) {
    const normalized = family.toLowerCase();
    if (seen.has(normalized)) return new Error(`Native font stack repeats family ${family}.`);
    seen.add(normalized);
    const declared = Object.values(doc.assets).filter((asset): asset is NativeFontAsset => asset.type === "font" && asset.family.toLowerCase() === normalized);
    const matches = declared.filter(asset => nativeFontWeight(asset.weight) === request.weight && nativeFontItalic(asset.style) === request.italic);
    if (matches.length > 1) return new Error(`Native font ${family} has multiple assets for the requested weight and style.`);
    const bundled = NATIVE_BUNDLED_FAMILIES.some(name => name.toLowerCase() === normalized);
    if (matches.length === 0) {
      if (!bundled || declared.length !== 0 || ![400, 500, 600, 700].includes(request.weight)) return new Error(`Native font ${family} needs one local asset with the exact requested weight and style.`);
      selections.push({ family });
      continue;
    }
    const asset = matches[0]!;
    if (!isAbsolute(asset.src)) return new Error("Native custom fonts require a local absolute path.");
    selections.push({ family, asset });
  }
  return selections;
}

function nativeFontWeight(weight: number | string | undefined): number | undefined {
  const value = String(weight ?? 400).toLowerCase();
  if (value === "normal") return 400;
  if (value === "bold") return 700;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}
function nativeFontItalic(style: string | undefined): boolean | undefined {
  const value = (style ?? "normal").toLowerCase();
  return value === "normal" ? false : value === "italic" ? true : undefined;
}
function isNativeColor(value: unknown): value is string {
  return parsePaintColor(value) !== undefined;
}
function color(value: string): number[] {
  const rgba = parsePaintColor(value);
  if (!rgba) throw new Error("Unsupported native color. Use hex, rgb(), rgba() or transparent.");
  return rgba;
}
function budgetError(message: string) { return renderError({ code: "RENDER_FAILED", stage: "render", message }); }

// Filmcraft glyph clusters index UTF-8 bytes. JS string offsets count UTF-16 units.
const utf8 = new TextEncoder();
function captionSample(state: EvaluatedCaptionState, frame: number, style: KavioCaptionStyle | undefined): CaptionSample {
  const highlight = style?.highlight?.color ?? style?.color ?? "#000000";
  const scale = style?.highlight?.scale ?? 1;
  const highlights: [number, number][] = [];
  let text = state.lineText;
  if (state.highlightMode === "word" && state.words.length) {
    const gaps = captionWordGaps(state.lineText, state.words);
    let offset = 0;
    const parts: string[] = [];
    for (const [index, word] of state.words.entries()) {
      const gap = gaps[index]!;
      parts.push(gap, word.text);
      if (gap) offset += gap === " " ? 1 : utf8.encode(gap).length;
      const end = offset + utf8.encode(word.text).length;
      if (word.active && end > offset) highlights.push([offset, end]);
      offset = end;
    }
    parts.push(gaps[state.words.length]!);
    text = parts.join("");
  } else {
    text = wrapCaptionText(text, style);
    if (state.highlightMode === "line" && text) highlights.push([0, utf8.encode(text).length]);
  }
  if (highlights.length > 1024) throw budgetError("Too many simultaneous highlighted words.");
  if (utf8.encode(text).length > 16384) throw budgetError("Native caption exceeds 16384 UTF-8 bytes.");
  return { frame, text, highlights, color: color(highlight), ...(scale !== 1 && { scale }) };
}

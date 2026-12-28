import { env } from "node:process";
import { applyExportPreset, resolveDocumentProps } from "@kitsra/kavio-core";
import type { VideoDecoder } from "./native-stream.js";
import type { KavioDocument } from "@kitsra/kavio-schema";
import type { RenderCompositionMode, ResolvedRenderCompositionMode } from "./render-composition.js";
import { getDirectRenderSupport } from "./assemble-command.js";
import { getNativeRenderSupport } from "./native-scene.js";

/** Resolve an already selected export view. Auto only opts into experimental
 * native rendering when a binary was configured by the host. */
export function selectRenderBackend(view: KavioDocument, requested: RenderCompositionMode, nativeConfigured = false, decoder?: VideoDecoder):
  { renderMode: ResolvedRenderCompositionMode; reason: string } {
  const format = view.exports[0]?.format;
  if (requested === "ffmpeg-direct" && (format === "png" || format === "png-sequence")) {
    return { renderMode: "browser-overlay", reason: "FFmpeg-direct image requests use browser capture for compatibility." };
  }
  if (requested !== "auto") return { renderMode: requested, reason: `Explicitly selected ${requested}.` };
  // An explicit native decoder is a capability requirement. Pass the request
  // on to native preflight even if direct export would otherwise be eligible.
  if (decoder === "software-prefetch" || decoder === "videotoolbox") {
    return { renderMode: "native", reason: `The requested ${decoder} decoder requires native rendering.` };
  }
  const direct = getDirectRenderSupport(view);
  if (direct.ok) return { renderMode: "ffmpeg-direct", reason: "Eligible for FFmpeg-direct rendering. Use ffmpeg-direct to skip browser capture." };
  const native = nativeConfigured ? getNativeRenderSupport(view) : undefined;
  if (native?.ok) {
    return { renderMode: "native", reason: "The configured native renderer supports this export view." };
  }
  const nativeReason = native
    ? `Native rendering is unavailable at ${native.path}. ${native.reason}`
    : "Automatic native rendering requires a configured nativeBinary or KAVIO_NATIVE_BINARY.";
  return { renderMode: "browser-overlay", reason: `Use browser-overlay because FFmpeg-direct is unavailable${direct.layerId === undefined ? "" : ` at layer "${direct.layerId}"`}: ${direct.reason} ${nativeReason}` };
}

/** Static export eligibility. Does not launch hardware, open media or expand frame states. */
export function inspectRenderBackends(document: KavioDocument, options: {
  props?: Record<string, unknown>;
  nativeConfigured?: boolean;
} = {}) {
  const resolved = resolveDocumentProps(document, options.props);
  if (!resolved.ok) return { ok: false as const, errors: resolved.errors };
  const presets = resolved.value.exports.map(preset => {
    const view = applyExportPreset(resolved.value, preset);
    return {
      name: preset.name,
      format: preset.format,
      width: view.composition.width,
      height: view.composition.height,
      direct: getDirectRenderSupport(view),
      native: getNativeRenderSupport(view),
      automatic: selectRenderBackend(view, "auto", options.nativeConfigured ?? Boolean(env.KAVIO_NATIVE_BINARY))
    };
  });
  return { ok: true as const, presets };
}

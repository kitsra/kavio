import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { nativeTransitionTypes, videoToolboxInputSupport } from "@kitsra/kavio-render";
import { blendModes, transitionTypes } from "@kitsra/kavio-schema";
import { DEFAULT_RESOURCE_LIMITS } from "@kitsra/kavio-core";
import { STANDARD_PRESETS } from "./handlers.js";
import type { ResourceDefinition } from "./types.js";

const require = createRequire(import.meta.url);

function readSchema(): string {
  return readFileSync(require.resolve("@kitsra/kavio-schema/schema"), "utf8");
}

const BASIC_EXAMPLE = {
  version: "0.1",
  composition: { width: 1080, height: 1920, fps: 30, durationFrames: 90, background: "#101820" },
  props: {
    headline: { type: "string", default: "Your headline" }
  },
  assets: {},
  layers: [
    { id: "bg", type: "shape", shape: "rect", fill: "#101820", startFrame: 0, durationFrames: 90 },
    {
      id: "headline",
      type: "text",
      text: "{{headline}}",
      startFrame: 6,
      durationFrames: 78,
      position: { x: 540, y: 860 },
      anchor: "center",
      style: { fontFamily: "Inter", fontSize: 72, fontWeight: 800, color: "#FFFFFF", align: "center" },
      keyframes: {
        opacity: [
          { frame: 0, value: 0 },
          { frame: 12, value: 1, easing: "outCubic" }
        ]
      }
    }
  ],
  audio: [],
  exports: [{ name: "reels", format: "mp4", codec: "h264", width: 1080, height: 1920 }]
};

const ENUMS = {
  layerType: ["video", "image", "text", "shape", "caption"],
  assetType: ["video", "image", "audio", "font"],
  fit: ["cover", "contain", "fill", "none"],
  anchor: ["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"],
  easing: [
    "linear",
    "hold",
    "inQuad",
    "outQuad",
    "inOutQuad",
    "inCubic",
    "outCubic",
    "inOutCubic",
    "inCirc",
    "outCirc",
    "inOutCirc",
    "inExpo",
    "outExpo",
    "inOutExpo",
    "anticipate",
    "back",
    "inBack",
    "outBack",
    "inOutBack",
    "inElastic",
    "outElastic",
    "inOutElastic",
    "inBounce",
    "outBounce",
    "inOutBounce"
  ],
  timing: ["tween", "spring", "steps", "sequence", "stagger"],
  preset: ["fadeIn", "fadeOut", "slideUp", "slideDown", "slideLeft", "slideRight", "popIn", "zoomIn"],
  presetNamespace: ["transition", "cinematic", "textMotion", "camera", "effect"],
  effect: ["blur", "brightness", "contrast", "saturate", "tint"],
  transitionTiming: ["tween"],
  maskSourceKind: ["shape", "asset", "procedural"],
  shapeLayer: ["rect", "circle"],
  maskShape: ["rect", "circle", "diamond"],
  proceduralMask: ["linearGradient", "radialGradient", "scanlines"],
  maskAssetMode: ["alpha", "luminance"],
  transition: [...transitionTypes],
  cameraMotion: ["kenBurns", "pushIn", "pullBack", "pan", "tilt"],
  audioRole: ["music", "voiceover", "sfx", "source"],
  exportFormat: ["mp4", "webm", "mov", "gif", "png-sequence", "png"],
  propType: ["string", "number", "boolean", "color", "url", "enum", "asset"]
};

const CURRENT_TRANSITION_SUPPORT = Object.fromEntries(
  ENUMS.transition.map((transition) => [
    transition,
    {
      browserPreview: "stable",
      stillFrameRender: "stable",
      opaqueVideoRender: "stable",
      transparentVideoRender: "stable",
      gifRender: "stable",
      pngSequenceRender: "unsupported",
      nativeRender: [
        "fade", "crossfade", "wipe", "slide", "push", "iris", "expandMask", "clockWipe",
        "zoom", "blurDissolve", "dip", "colorDissolve", "filmFlash", "squeeze", "letterboxReveal",
        "cover", "reveal", "diagonalWipe", "grayscaleDissolve", "barWipe"
      ].includes(transition)
        ? "stable"
        : "unsupported",
      nativeRenderNote: "FFmpeg-direct transition support requires a linear, exactly overlapped, full-frame image transition track. Some native filters only support default strength, circle shapes, black/white colors, or default direction."
    }
  ])
);

const CURRENT_EFFECT_SUPPORT = Object.fromEntries(
  ENUMS.effect.map((effect) => [
    effect,
    {
      browserPreview: "experimental",
      stillFrameRender: "experimental",
      opaqueVideoRender: "experimental",
      transparentVideoRender: "experimental",
      gifRender: "experimental",
      pngSequenceRender: "experimental",
      nativeRender: "experimental",
      rustCpu: "experimental",
      metal: "experimental",
      note: "The browser paints graphics effects. FFmpeg-direct and browser-overlay video planes cannot apply them. Native CPU accepts one of each kind with bounded values and hex or RGB tint. Metal supports the color controls and bounded blur. See nativePrototype.metalBlur."
    }
  ])
);

const MASK_SOURCE_SUPPORT = {
  shape: {
    stable: ["rect", "circle", "diamond"],
    experimental: ["bar", "grid", "tiles"],
    unsupported: [],
    browserPreview: "stable",
    stillFrameRender: "stable",
    opaqueVideoRender: "stable",
    transparentVideoRender: "stable",
    gifRender: "stable",
    pngSequenceRender: "experimental",
    nativeRender: "experimental",
    note: "CPU and Metal support static rect, circle and diamond masks with opacity and inversion."
  },
  asset: {
    stable: ["image-alpha"],
    experimental: ["image-luma"],
    unsupported: ["video-luma"],
    browserPreview: "stable",
    stillFrameRender: "stable",
    opaqueVideoRender: "stable",
    transparentVideoRender: "stable",
    gifRender: "stable",
    pngSequenceRender: "experimental",
    nativeRender: "experimental",
    note: "CPU and Metal retain local alpha or luminance masks in layer coordinates with optional inversion, up to 64 MiB total."
  },
  procedural: {
    stable: ["linearGradient", "radialGradient", "scanlines"],
    experimental: ["noise", "threshold", "dither"],
    unsupported: ["liquid", "shaderImageReveal"],
    browserPreview: "stable",
    stillFrameRender: "stable",
    opaqueVideoRender: "stable",
    transparentVideoRender: "stable",
    gifRender: "stable",
    pngSequenceRender: "experimental",
    nativeRender: "experimental",
    note: "Stable procedural masks require an integer seed even when the current CSS rendering is simple."
  },
  generatedOverlay: {
    stable: [],
    experimental: [],
    unsupported: ["filmFlash", "lightLeak", "filmBurn", "grain", "vignette", "chromaticOffset"],
    browserPreview: "unsupported",
    stillFrameRender: "unsupported",
    opaqueVideoRender: "unsupported",
    transparentVideoRender: "unsupported",
    gifRender: "unsupported",
    pngSequenceRender: "unsupported",
    nativeRender: "unsupported",
    note: "Generated overlays are reserved for future deterministic overlay/effect work and are not valid layer masks today."
  }
};

const MOTION_SUPPORT = {
  nativePrototype: {
    renderer: "Rust retained surfaces; FFmpeg encoding",
    layers: ["image", "text", "rect", "circle", "video", "caption"],
    transitions: [...nativeTransitionTypes],
    fonts: ["Inter", "JetBrains Mono", "Noto Serif"],
    constraints: ["explicit layer dimensions", "local images and video", "eight video layers maximum", "inline captions with explicit height or bounded no-wrap cue heights and optional safe area", "bundled or exact local font faces", "opaque sRGB output"],
    decoders: ["software", "software-prefetch (one extra RGBA frame per forward video)", "videotoolbox (macOS, CFR or VFR H.264 or tagged SDR HEVC Main with bounded reordering on the RGB path, H.264 or HEVC with bounded reordering on the shared Metal path)"],
    compositors: ["cpu", "metal", "prefer-metal"],
    imageExports: { formats: ["png", "png-sequence"], alpha: false, stillFrameWindow: "half-open" },
    reverse: "Reverse video uses software or buffered standalone VideoToolbox. Only forward layers can use software prefetch. Zero-copy video requires all layers to play forward.",
    videoToolboxInputSupport,
    naturalSize: { fit: "none", image: true, videoDecoders: ["software", "software-prefetch", "videotoolbox"] },
    subjectCrop: { fit: "cover", static: ["software","software-prefetch","videotoolbox"], animated: ["software","software-prefetch","videotoolbox"], maxSamples:8192,
      hint: "Standalone VideoToolbox uses local ffprobe. Shared Metal reads track dimensions directly. Both support unmirrored right-angle display rotation. Hardware crop accepts at most 3840 pixels per edge and 8294400 pixels." },
    captionSafeAreas: ["bottom","center","top","point"],
    textGradient: { kinds: ["linear", "radial"], maxStops: 16, coordinates: "layer border box", activeHighlight: "solid" },
    textLayout: {directions:["ltr","rtl"], wrap:true, explicitBreaks:true, positiveLineClamp:true, captionCharacterLimit:true},
    captionHighlight: { modes: ["word", "line"], minScale: 0, maxScale: 4 },
    textMotion: Object.fromEntries(["typeOn", "scramble", "cascade", "trackingIn", "highlightSweep"]
      .map(kind => [kind, ["char", "word", "line", "none"]])),
    fragmentPaint: { maxSimultaneous:128, maxOffsetPixels:16384, sweepColor:"hex", sweepColors:["hex","rgb()","rgba()","transparent"], maxCandidateFrames:16384 },
    metalBlur: {maxLayers:8, maxScratchBytes:268435456, maxPaddedPixelsPerLayer:9437184, maxRadius:48},
    metalReveals: ["inset", "circle", "diamond", "diagonal", "clock", "bars", "grid", "tiles"],
    subtitleFiles: {formats:["srt","vtt"], sdk:"Pass subtitleRoot", mcp:"Use convert_subtitles and inline cues"},
    audioAutomation: {pan:[-1,1], volumeEnvelope:{maxKeys:64, maxCompositionKeys:512, interpolation:"linear"}},
    circle: { size: "equal positive pixel width and height", radius: "derived" },
    rectangles: ["fill", "radius", "inside stroke", "linear gradient", "radial gradient"],
    blendModes: [...blendModes],
    fontFallback: { maxFaces:16, systemDiscovery:false, syntax:"CSS family list", selection:"first-common-face", protectedGroups:["combining-marks","emoji-modifiers","ZWJ"] },
    checkpoints: { compositor:"cpu", decoder:"software", maxRawBytes:536870912 },
    unsupported: ["unresolved caption references", "system font discovery"],
    note: "Use renderMode native explicitly. Per-composition preflight is authoritative; other support entries describe browser rendering."
  },
  supportStates: ["stable", "previewOnly", "experimental", "unsupported"],
  renderTargets: [
    "browserPreview",
    "stillFrameRender",
    "opaqueVideoRender",
    "transparentVideoRender",
    "gifRender",
    "pngSequenceRender",
    "nativeRender"
  ],
  transitions: CURRENT_TRANSITION_SUPPORT,
  transitionSeries: {
    schema: "stable",
    coreEvaluation: "stable",
    cliInspect: "stable",
    mcpInspect: "stable",
    browserPreview: "stable",
    stillFrameRender: "stable",
    opaqueVideoRender: "stable",
    transparentVideoRender: "stable",
    gifRender: "stable",
    pngSequenceRender: "unsupported",
    nativeRender: "experimental",
    note: "Tracks compile to explicit overlap windows. Native supports the listed prototype transitions with one clip per layer and matching timing. Blur is limited to 48px and wash colors accept hex, rgb(), rgba() and transparent."
  },
  effects: CURRENT_EFFECT_SUPPORT,
  masks: MASK_SOURCE_SUPPORT,
  performanceBudgets: {
    maxBlurRadius: DEFAULT_RESOURCE_LIMITS.maxBlurRadius,
    maxFilteredLayers: DEFAULT_RESOURCE_LIMITS.maxFilteredLayers,
    maxMaskedLayers: DEFAULT_RESOURCE_LIMITS.maxMaskedLayers,
    maxMaskSourceWidth: DEFAULT_RESOURCE_LIMITS.maxMaskSourceWidth,
    maxMaskSourceHeight: DEFAULT_RESOURCE_LIMITS.maxMaskSourceHeight,
    maxTextMotionFragments: DEFAULT_RESOURCE_LIMITS.maxTextMotionFragments,
    maxProceduralMaskPixels: DEFAULT_RESOURCE_LIMITS.maxProceduralMaskPixels,
    maxTransitionDurationFrames: DEFAULT_RESOURCE_LIMITS.maxTransitionDurationFrames,
    note: "Render planning uses these budgets after export preset expansion."
  }
};

export const resources: ResourceDefinition[] = [
  {
    uri: "kavio://schema/0.1.json",
    name: "Kavio JSON Schema 0.1",
    description: "The canonical JSON Schema for a Kavio composition — the generation contract.",
    mimeType: "application/json",
    read: readSchema
  },
  {
    uri: "kavio://presets.json",
    name: "Export presets",
    description: "Standard social export presets shared with the Kavio builder SDK.",
    mimeType: "application/json",
    read: () => `${JSON.stringify(STANDARD_PRESETS, null, 2)}\n`
  },
  {
    uri: "kavio://examples/basic.json",
    name: "Basic example composition",
    description: "A minimal valid Kavio composition with a background, animated headline, and an export.",
    mimeType: "application/json",
    read: () => `${JSON.stringify(BASIC_EXAMPLE, null, 2)}\n`
  },
  {
    uri: "kavio://enums.json",
    name: "Enum reference",
    description: "Allowed values for layer/asset types, easings, timing types, effects, transitions, formats, and prop types.",
    mimeType: "application/json",
    read: () => `${JSON.stringify(ENUMS, null, 2)}\n`
  },
  {
    uri: "kavio://motion-support.json",
    name: "Motion support matrix",
    description: "Current transition/effect support states by render target plus motion performance budgets.",
    mimeType: "application/json",
    read: () => `${JSON.stringify(MOTION_SUPPORT, null, 2)}\n`
  }
];

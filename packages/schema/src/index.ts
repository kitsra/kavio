export const schemaVersion = "0.1" as const;

export type KavioSchemaVersion = typeof schemaVersion;
export type KavioJsonPrimitive = string | number | boolean | null;
export type KavioJsonValue = KavioJsonPrimitive | KavioJsonValue[] | { [key: string]: KavioJsonValue };

export type KavioErrorStage = "validation" | "ingest" | "render" | "ffmpeg" | "io";
export type KavioErrorSeverity = "error" | "warning";

export interface KavioError {
  code: string;
  severity: KavioErrorSeverity;
  message: string;
  path: string;
  stage: KavioErrorStage;
  hint?: string;
  retryable: boolean;
}

export interface ValidationResult {
  ok: boolean;
  errors: KavioError[];
}

export interface KavioMetadata {
  title?: string;
  author?: string;
  tags?: string[];
  createdAt?: string;
  [key: string]: KavioJsonValue | undefined;
}

export interface CompositionTiming {
  width: number;
  height: number;
  fps: 24 | 25 | 30 | 50 | 60 | number;
  durationFrames: number;
  background?: KavioColor | "transparent";
  colorSpace?: KavioColorSpace;
}

export type KavioColorSpace = "srgb" | "display-p3";
export type KavioColor = string;
export type KavioFrame = number;
export type KavioDimension = number | KavioRelativeUnit;
export type KavioRelativeUnit = `${number}%` | `${number}%w` | `${number}%h`;

export interface KavioPosition {
  x?: KavioDimension;
  y?: KavioDimension;
}

export interface KavioSize {
  width?: KavioDimension;
  height?: KavioDimension;
}

export type KavioAnchorName =
  | "top-left"
  | "top"
  | "top-right"
  | "left"
  | "center"
  | "right"
  | "bottom-left"
  | "bottom"
  | "bottom-right";

export interface KavioAnchorPoint {
  x: number;
  y: number;
}

export type KavioAnchor = KavioAnchorName | KavioAnchorPoint;

export type KavioPropType = "string" | "number" | "boolean" | "color" | "url" | "enum" | "asset";

export interface KavioPropDefinition {
  type: KavioPropType;
  required?: boolean;
  default?: KavioJsonValue;
  maxLength?: number;
  min?: number;
  max?: number;
  options?: KavioJsonPrimitive[];
  description?: string;
}

export type KavioPropsDefinition = Record<string, KavioPropDefinition>;

export type KavioAssetType = "video" | "image" | "audio" | "font" | "subtitle";

export interface KavioAssetBase {
  type: KavioAssetType;
  src: string;
  checksum?: string;
}

export interface KavioTimedAssetBase extends KavioAssetBase {
  trimStartFrames?: KavioFrame;
  trimEndFrames?: KavioFrame | null;
  loop?: boolean;
}

export interface KavioVideoAsset extends KavioTimedAssetBase {
  type: "video";
}

export interface KavioImageAsset extends KavioAssetBase {
  type: "image";
}

export interface KavioAudioAsset extends KavioTimedAssetBase {
  type: "audio";
}

export interface KavioFontAsset extends KavioAssetBase {
  type: "font";
  family: string;
  weight?: number | string;
  style?: "normal" | "italic" | "oblique" | string;
}

export interface KavioSubtitleAsset extends KavioAssetBase { type: "subtitle" }

export type KavioAssetDefinition = KavioSubtitleAsset | KavioVideoAsset | KavioImageAsset | KavioAudioAsset | KavioFontAsset;
export type KavioAssets = Record<string, KavioAssetDefinition>;

export type KavioLayerType = "video" | "image" | "text" | "shape" | "caption";
export type KavioFit = "cover" | "contain" | "fill" | "none";
export type KavioTextAlign = "left" | "center" | "right";
export type KavioTextSplitMode = "none" | "word" | "char" | "line";
export type KavioTextMotionType = "typeOn" | "cascade" | "scramble" | "highlightSweep" | "trackingIn";
export type KavioTextMotionOrigin = "start" | "center" | "end";
export type KavioMaskShape = "rect" | "circle" | "diamond";
export type KavioMaskDirection = "up" | "down" | "left" | "right";
export type KavioProceduralMaskType = "linearGradient" | "radialGradient" | "scanlines";
export type KavioMaskSource =
  | { kind: "shape"; shape: KavioMaskShape }
  | { kind: "asset"; asset: string; mode?: "alpha" | "luminance"; resolution?: KavioMaskResolution }
  | {
      kind: "procedural";
      type: KavioProceduralMaskType;
      seed: number;
      direction?: KavioMaskDirection;
      softness?: number;
      frequency?: number;
      resolution?: KavioMaskResolution;
    };
export interface KavioMaskResolution {
  width: number;
  height: number;
}
export interface KavioLayerMask {
  source: KavioMaskSource;
  opacity?: number;
  invert?: boolean;
}
export type KavioEasingName =
  | "linear"
  | "hold"
  | "inQuad"
  | "outQuad"
  | "inOutQuad"
  | "inCubic"
  | "outCubic"
  | "inOutCubic"
  | "inCirc"
  | "outCirc"
  | "inOutCirc"
  | "inExpo"
  | "outExpo"
  | "inOutExpo"
  | "anticipate"
  | "back"
  | "inBack"
  | "outBack"
  | "inOutBack"
  | "inElastic"
  | "outElastic"
  | "inOutElastic"
  | "inBounce"
  | "outBounce"
  | "inOutBounce";
export type KavioEasing = KavioEasingName | `cubic-bezier(${number},${number},${number},${number})`;
export type KavioTimingType = "tween" | "spring" | "steps" | "sequence" | "stagger";

export interface KavioTweenTiming {
  type: "tween";
  durationFrames?: KavioFrame;
  easing?: KavioEasing;
}

export interface KavioSpringTiming {
  type: "spring";
  durationFrames?: KavioFrame;
  stiffness?: number;
  damping?: number;
  mass?: number;
  restSpeed?: number;
  bounce?: number;
}

export interface KavioStepsTiming {
  type: "steps";
  durationFrames?: KavioFrame;
  steps: number;
  direction?: "start" | "end";
}

export interface KavioSequenceSegment {
  durationFrames: KavioFrame;
  timing?: KavioTiming;
  from?: number;
  to?: number;
}

export interface KavioSequenceTiming {
  type: "sequence";
  segments: KavioSequenceSegment[];
}

export interface KavioStaggerTiming {
  type: "stagger";
  timing: KavioTiming;
  childCount: number;
  eachFrames: KavioFrame;
  childIndex?: number;
  from?: "start" | "center" | "end";
}

export type KavioTiming = KavioTweenTiming | KavioSpringTiming | KavioStepsTiming | KavioSequenceTiming | KavioStaggerTiming;
export type KavioAnimatableProperty = "opacity" | "x" | "y" | "scale" | "rotation";
export type KavioAnimationPreset =
  | "fadeIn"
  | "fadeOut"
  | "slideUp"
  | "slideDown"
  | "slideLeft"
  | "slideRight"
  | "popIn"
  | "zoomIn";

export interface KavioKeyframe {
  frame: KavioFrame;
  value: number;
  easing?: KavioEasing;
  timing?: KavioTiming;
}

export type KavioKeyframes = Partial<Record<KavioAnimatableProperty, KavioKeyframe[]>>;

export type KavioEffect =
  | { type: "blur"; radius: number }
  | { type: "brightness"; value: number }
  | { type: "contrast"; value: number }
  | { type: "saturate"; value: number }
  | { type: "tint"; color: KavioColor };

export const transitionTypes = [
  "fade",
  "slide",
  "wipe",
  "crossfade",
  "zoom",
  "push",
  "spin",
  "rotate",
  "flip",
  "blurDissolve",
  "colorDissolve",
  "dip",
  "iris",
  "stretch",
  "squeeze",
  "clockWipe",
  "barWipe",
  "gridWipe",
  "tileReveal",
  "radialBlur",
  "zoomBlur",
  "bookFlip",
  "pageCurlLite",
  "skewSlide",
  "expandMask",
  "letterboxReveal",
  "filmFlash",
  "cameraWhip",
  "cover",
  "reveal",
  "diagonalWipe",
  "grayscaleDissolve",
  "none",
  "pushCut",
  "zoomInOut",
  "dreamyZoom"
] as const;
export type KavioTransitionType = (typeof transitionTypes)[number];
export type KavioTransitionDirection = "up" | "down" | "left" | "right";
export type KavioTransitionAxis = "x" | "y";
export type KavioTransitionShape = "circle" | "diamond";
export type KavioTransitionCorner = "top-left" | "top-right" | "bottom-left" | "bottom-right";

export interface KavioTransition {
  type: KavioTransitionType;
  durationFrames?: KavioFrame;
  direction?: KavioTransitionDirection;
  axis?: KavioTransitionAxis;
  shape?: KavioTransitionShape;
  corner?: KavioTransitionCorner;
  color?: KavioColor;
  amount?: number;
  intensity?: number;
  rows?: number;
  columns?: number;
  easing?: KavioEasing;
  timing?: KavioTiming;
}

export interface KavioTransitionPresentation {
  type: KavioTransitionType;
  direction?: KavioTransitionDirection;
  axis?: KavioTransitionAxis;
  shape?: KavioTransitionShape;
  corner?: KavioTransitionCorner;
  color?: KavioColor;
  amount?: number;
  intensity?: number;
  rows?: number;
  columns?: number;
}

export interface KavioTransitionTweenTiming {
  type: "tween";
  durationFrames: KavioFrame;
  easing?: KavioEasing;
}

export type KavioTransitionTiming = KavioTransitionTweenTiming;

export interface KavioTransitionSeriesDefinition {
  presentation: KavioTransitionPresentation;
  timing: KavioTransitionTiming;
}

export interface KavioTrackClip {
  id: string;
  layerId: string;
  startFrame: KavioFrame;
  durationFrames: KavioFrame;
  transitionFromPrevious?: KavioTransitionSeriesDefinition;
}

export interface KavioTrack {
  id: string;
  clips: KavioTrackClip[];
}

export interface KavioSubjectCropKeyframe {
  frame: KavioFrame;
  x: number;
  y: number;
  easing?: KavioEasing;
}

export type KavioVideoCrop =
  | { mode: "center" }
  | {
      mode: "subject";
      x?: number;
      y?: number;
      keyframes?: KavioSubjectCropKeyframe[];
      smoothingFrames?: KavioFrame;
      source?: string;
    };

export const blendModes = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "difference", "exclusion", "hard-light"] as const;
export type KavioBlendMode = typeof blendModes[number];

export interface KavioLayerBase {
  blendMode?: KavioBlendMode;
  id: string;
  type: KavioLayerType;
  startFrame: KavioFrame;
  durationFrames: KavioFrame;
  position?: KavioPosition;
  anchor?: KavioAnchor;
  size?: KavioSize;
  opacity?: number;
  rotation?: number;
  scale?: number;
  z?: number | null;
  track?: string;
  keyframes?: KavioKeyframes;
  effects?: KavioEffect[];
  mask?: KavioLayerMask | null;
  transitionIn?: KavioTransition | null;
  transitionOut?: KavioTransition | null;
}

export interface KavioVideoLayer extends KavioLayerBase {
  type: "video";
  asset: string;
  fit?: KavioFit;
  crop?: KavioVideoCrop;
  muted?: boolean;
  volume?: number;
  /** Source frames to skip after the asset's trimStartFrames. */
  offsetFrames?: KavioFrame;
  /** Zero freezes the source picture at trimStartFrames + offsetFrames. */
  playbackRate?: number;
  /** Play the sampled picture sequence backwards. Explicit audio tracks keep their own clocks. */
  reverse?: boolean;
}

export interface KavioImageLayer extends KavioLayerBase {
  type: "image";
  asset: string;
  fit?: KavioFit;
}

export interface KavioTextStroke {
  color: KavioColor;
  width: number;
}

export interface KavioTextShadow {
  color: KavioColor;
  x: number;
  y: number;
  blur: number;
}

export interface KavioTextStyle {
  fontFamily?: string;
  fontSize?: number;
  fontWeight?: number | string;
  fontStyle?: "normal" | "italic" | "oblique" | string;
  color?: KavioColor;
  gradient?: KavioShapeGradient;
  align?: KavioTextAlign;
  direction?: "ltr" | "rtl";
  lineHeight?: number;
  letterSpacing?: number;
  maxLines?: number;
  wrap?: boolean;
  background?: KavioColor | null;
  padding?: number;
  stroke?: KavioTextStroke | null;
  shadow?: KavioTextShadow | null;
}

export interface KavioTextRestingBox {
  width?: number;
  height?: number;
}

export interface KavioTextMotion {
  type: KavioTextMotionType;
  split?: KavioTextSplitMode;
  durationFrames?: KavioFrame;
  easing?: KavioEasing;
  staggerFrames?: KavioFrame;
  origin?: KavioTextMotionOrigin;
  seed?: number;
  preserveLayout?: boolean;
  restingBox?: KavioTextRestingBox;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  intensity?: number;
  color?: KavioColor;
}

export interface KavioTextLayer extends KavioLayerBase {
  type: "text";
  text: string;
  style?: KavioTextStyle;
  textMotion?: KavioTextMotion;
}

export interface KavioShapeStroke {
  color: KavioColor;
  width: number;
}

export interface KavioGradientStop { offset: number; color: string }
export type KavioShapeGradient =
  | { kind: "linear"; angle?: number; stops: KavioGradientStop[] }
  | { kind: "radial"; stops: KavioGradientStop[] };

export function isShapeGradient(value: unknown): value is KavioShapeGradient {
  if (!isRecord(value) || (value.kind !== "linear" && value.kind !== "radial") ||
      Object.keys(value).some(key=>key !== "kind" && key !== "stops" && key !== "angle") ||
      !Array.isArray(value.stops) || value.stops.length < 2 || value.stops.length > 16) return false;
  if (value.angle !== undefined && (value.kind !== "linear" || typeof value.angle !== "number" ||
      !Number.isFinite(value.angle) || Math.abs(value.angle) > 360)) return false;
  let previous = -1;
  for (const stop of value.stops) {
    if (!isRecord(stop) || Object.keys(stop).some(key=>key !== "color" && key !== "offset") ||
        typeof stop.offset !== "number" || !Number.isFinite(stop.offset) || stop.offset < 0 ||
        stop.offset <= previous || stop.offset > 1 || typeof stop.color !== "string" ||
        !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(stop.color)) return false;
    previous=stop.offset;
  }
  return true;
}

export function isCircleSize(size: unknown): size is { width: number; height: number } {
  return isRecord(size) && typeof size.width === "number" && Number.isFinite(size.width)
    && size.width > 0 && size.width === size.height;
}

export interface KavioShapeLayer extends KavioLayerBase {
  type: "shape";
  shape: "rect" | "circle";
  fill?: KavioColor;
  gradient?: KavioShapeGradient;
  stroke?: KavioShapeStroke | null;
  radius?: number;
}

export interface KavioCaptionWord {
  startFrame: KavioFrame;
  endFrame: KavioFrame;
  text: string;
}

export interface KavioCaptionCue {
  startFrame: KavioFrame;
  endFrame: KavioFrame;
  text: string;
  words?: KavioCaptionWord[];
}

export type KavioCaptionSource =
  | { kind: "inline"; cues: KavioCaptionCue[] }
  | { kind: "vtt"; asset: string }
  | { kind: "srt"; asset: string }
  | { kind: "asset"; asset: string };

export interface KavioCaptionHighlight {
  mode: "none" | "word" | "line";
  color?: KavioColor;
  scale?: number;
}

export interface KavioCaptionStyle extends KavioTextStyle {
  maxCharsPerLine?: number;
  highlight?: KavioCaptionHighlight;
}

export type KavioCaptionSafeArea = "bottom" | "center" | "top" | KavioPosition;

export interface KavioCaptionLayer extends KavioLayerBase {
  type: "caption";
  source: KavioCaptionSource;
  style?: KavioCaptionStyle;
  safeArea?: KavioCaptionSafeArea;
}

export type KavioLayer =
  | KavioVideoLayer
  | KavioImageLayer
  | KavioTextLayer
  | KavioShapeLayer
  | KavioCaptionLayer;

export type KavioAudioRole = "music" | "voiceover" | "sfx" | "source";

export interface KavioAudioDuck {
  against: KavioAudioRole;
  amountDb: number;
  attackFrames?: KavioFrame;
  releaseFrames?: KavioFrame;
}

export interface KavioAudioTrack {
  id: string;
  asset: string;
  role: KavioAudioRole;
  startFrame: KavioFrame;
  durationFrames?: KavioFrame;
  offsetFrames?: KavioFrame;
  volume?: number;
  /** Stereo equal-power panning from full left (-1) to full right (1). */
  pan?: number;
  /** Linear track-local gain multipliers. Frame durationFrames is the end boundary. */
  volumeEnvelope?: Array<{ frame: KavioFrame; value: number }>;
  fadeInFrames?: KavioFrame;
  fadeOutFrames?: KavioFrame;
  loop?: boolean;
  duck?: KavioAudioDuck;
}

export type KavioExportFormat = "mp4" | "webm" | "mov" | "gif" | "png-sequence" | "png";
export type KavioExportCodec = "h264" | "hevc" | "av1" | "vp9" | "prores";
export type KavioAudioCodec = "aac" | "opus" | "mp3" | "pcm";

export function extensionForFormat(format: KavioExportFormat): string {
  return format === "png-sequence" ? "zip" : format;
}

export type KavioLayerOverride = Partial<
  Omit<KavioLayer, "id" | "type" | "startFrame" | "durationFrames">
> & {
  startFrame?: KavioFrame;
  durationFrames?: KavioFrame;
  style?: KavioCaptionStyle;
};

export interface KavioExportPreset {
  name: string;
  format: KavioExportFormat;
  codec?: KavioExportCodec;
  width: number;
  height: number;
  fps?: number;
  /** For still-image formats (png): the composition frame to capture. Default 0. */
  frame?: KavioFrame;
  bitrate?: string;
  crf?: number;
  audioCodec?: KavioAudioCodec;
  audioBitrate?: string;
  loudnessLufs?: number;
  background?: KavioColor | "transparent" | null;
  layerOverrides?: Record<string, KavioLayerOverride>;
}

export interface KavioDocument {
  version: KavioSchemaVersion;
  metadata?: KavioMetadata;
  composition: CompositionTiming;
  props?: KavioPropsDefinition;
  assets: KavioAssets;
  layers: KavioLayer[];
  tracks?: KavioTrack[];
  audio?: KavioAudioTrack[];
  /** Sum at authored gains without automatic loudness or track normalization. */
  audioMix?: "sum" | "normalized";
  exports: KavioExportPreset[];
}

export const supportedMigrationVersions = [schemaVersion] as const;

export type KavioMigrationVersion = (typeof supportedMigrationVersions)[number];

export interface MigrateCompositionOptions {
  fromVersion?: KavioMigrationVersion;
  toVersion?: KavioMigrationVersion;
}

export type KavioMigration = (document: KavioDocument) => KavioDocument;

export function migrateComposition01To01(document: KavioDocument): KavioDocument {
  const validation = validateComposition(document);
  if (!validation.ok) {
    throw Object.assign(new TypeError("Cannot migrate invalid Kavio composition."), { errors: validation.errors });
  }
  return document;
}

export const schemaMigrations: Readonly<Record<KavioMigrationVersion, Readonly<Record<KavioMigrationVersion, KavioMigration>>>> = {
  "0.1": {
    "0.1": migrateComposition01To01
  }
};

export function migrateComposition(document: KavioDocument, options: MigrateCompositionOptions = {}): KavioDocument {
  const fromVersion = options.fromVersion ?? document.version;
  const toVersion = options.toVersion ?? schemaVersion;

  if (document.version !== fromVersion || !Object.hasOwn(schemaMigrations, fromVersion) ||
      !Object.hasOwn(schemaMigrations[fromVersion], toVersion)) {
    throw new RangeError(`Unsupported Kavio schema migration from ${fromVersion} to ${toVersion}.`);
  }

  return schemaMigrations[fromVersion][toVersion](document);
}

type AssetType = KavioAssetType;
type LayerType = "video" | "image" | "text" | "shape" | "caption";
type PropType = "string" | "number" | "boolean" | "color" | "url" | "enum" | "asset";
type ExportFormat = "mp4" | "webm" | "mov" | "gif" | "png-sequence" | "png";
type AnimatableProperty = "opacity" | "x" | "y" | "scale" | "rotation";

interface AssetInfo {
  id: string;
  path: string;
  type: AssetType;
  loopRange?: {start:number; end:number};
  family?: string;
}

interface PropInfo {
  name: string;
  path: string;
  type: PropType;
  options?: readonly unknown[];
  hasDefault: boolean;
  required: boolean;
}

interface LayerInfo {
  id: string;
  path: string;
  type?: LayerType;
}

interface TrackClipInfo {
  startFrame: number | undefined;
  durationFrames: number | undefined;
}

interface CompositionInfo {
  background?: string;
  durationFrames?: number;
  fps?: number;
}

const ASSET_TYPES = new Set<AssetType>(["video", "image", "audio", "font", "subtitle"]);
const LAYER_TYPES = new Set<LayerType>(["video", "image", "text", "shape", "caption"]);
const PROP_TYPES = new Set<PropType>(["string", "number", "boolean", "color", "url", "enum", "asset"]);
const EXPORT_FORMATS = new Set<ExportFormat>(["mp4", "webm", "mov", "gif", "png-sequence", "png"]);
const FIT_VALUES = new Set(["cover", "contain", "fill", "none"]);
const TEXT_ALIGN_VALUES = new Set(["left", "center", "right"]);
const TEXT_MOTION_TYPES = new Set<KavioTextMotionType>([
  "typeOn",
  "cascade",
  "scramble",
  "highlightSweep",
  "trackingIn"
]);
const TEXT_SPLIT_MODES = new Set<KavioTextSplitMode>(["none", "word", "char", "line"]);
const TEXT_MOTION_ORIGINS = new Set<KavioTextMotionOrigin>(["start", "center", "end"]);
const MASK_SOURCE_KINDS = new Set(["shape", "asset", "procedural"]);
const MASK_SHAPES = new Set(["rect", "circle", "diamond"]);
const MASK_ASSET_MODES = new Set(["alpha", "luminance"]);
const PROCEDURAL_MASK_TYPES = new Set(["linearGradient", "radialGradient", "scanlines"]);
const MASK_DIRECTIONS = new Set(["up", "down", "left", "right"]);
const TRANSITION_TYPES = new Set<KavioTransitionType>(transitionTypes);
const TRANSITION_DIRECTIONS = new Set(["up", "down", "left", "right"]);
const TRANSITION_AXES = new Set(["x", "y"]);
const TRANSITION_SHAPES = new Set(["circle", "diamond"]);
const TRANSITION_CORNERS = new Set(["top-left", "top-right", "bottom-left", "bottom-right"]);
const ANCHOR_VALUES = new Set([
  "top-left",
  "top",
  "top-right",
  "left",
  "center",
  "right",
  "bottom-left",
  "bottom",
  "bottom-right"
]);
const ANIMATABLE_PROPERTIES = new Set<AnimatableProperty>(["opacity", "x", "y", "scale", "rotation"]);
const EASING_VALUES = new Set([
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
]);
const TIMING_TYPES = new Set<KavioTimingType>(["tween", "spring", "steps", "sequence", "stagger"]);
const AUDIO_ROLES = new Set(["music", "voiceover", "sfx", "source"]);
const CAPTION_SOURCE_KINDS = new Set(["inline", "vtt", "srt", "asset"]);
const WEB_SAFE_FONT_FAMILIES = new Set([
  "arial",
  "helvetica",
  "times new roman",
  "georgia",
  "courier new",
  "verdana",
  "system-ui",
  "sans-serif",
  "serif",
  "monospace",
  "inter"
]);

/**
 * Parse the useful, deterministic subset of CSS `font-family` syntax used by
 * Kavio documents. CSS allows a comma-separated list of either quoted family
 * names or unquoted names (whose internal whitespace is significant). We
 * intentionally reject CSS escapes: accepting them would require a full CSS
 * tokenizer and could make the native face differ from the browser face.
 */
export function parseCssFontFamilyStack(value: string): string[] {
  const families: string[] = [];
  let index = 0;
  const skipSpace = () => {
    while (index < value.length && /\s/.test(value[index]!)) index += 1;
  };
  skipSpace();
  if (index >= value.length) throw new TypeError("fontFamily contains an empty family name.");
  while (index < value.length) {
    let family = "";
    const quote = value[index];
    if (quote === "\"" || quote === "'") {
      index += 1;
      const start = index;
      while (index < value.length && value[index] !== quote) {
        if (value[index] === "\\") throw new TypeError("fontFamily CSS escapes are unsupported; use an unescaped declared family name.");
        index += 1;
      }
      if (index >= value.length) throw new TypeError("fontFamily has an unterminated quoted family name.");
      family = value.slice(start, index);
      index += 1;
      skipSpace();
      if (index < value.length && value[index] !== ",") throw new TypeError("fontFamily must separate family names with commas.");
    } else {
      const start = index;
      while (index < value.length && value[index] !== ",") {
        const character = value[index]!;
        if (character === "\"" || character === "'" || character === "\\") throw new TypeError("fontFamily has an invalid unquoted family name.");
        index += 1;
      }
      family = value.slice(start, index).trim();
    }
    if (!family) throw new TypeError("fontFamily contains an empty family name.");
    families.push(family);
    if (index >= value.length) break;
    index += 1;
    skipSpace();
    if (index >= value.length) throw new TypeError("fontFamily must not end with a comma.");
  }
  return families;
}
const PLACEHOLDER_PATTERN = /{{\s*([^{}]+?)\s*}}/g;
const PROP_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const CUBIC_BEZIER_PATTERN =
  /^cubic-bezier\(\s*(-?(?:\d+|\d*\.\d+))\s*,\s*(-?(?:\d+|\d*\.\d+))\s*,\s*(-?(?:\d+|\d*\.\d+))\s*,\s*(-?(?:\d+|\d*\.\d+))\s*\)$/;

export function validateComposition(input: unknown): ValidationResult {
  const errors: KavioError[] = [];

  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [validationError("SCHEMA_DOCUMENT_TYPE", "", "Composition must be an object.")]
    };
  }

  validateTopLevelShape(input, errors);
  const props = validateProps(input.props, errors);
  const composition = validateCompositionTiming(input.composition, errors);
  const assets = validateAssets(input.assets, errors);
  const layers = validateLayers(input.layers, assets, composition, errors);

  validateTracks(input.tracks, layers, composition, errors);
  validateAudio(input.audio, assets, composition, errors);
  optionalEnum(input, "audioMix", "audioMix", new Set(["sum", "normalized"]), errors);
  validateExports(input.exports, layers, assets, composition, errors);
  validateInterpolations(input, props, errors);

  return { ok: errors.every((error) => error.severity !== "error"), errors };
}

function validateTopLevelShape(input: Record<string, unknown>, errors: KavioError[]): void {
  if (typeof input.version !== "string") {
    errors.push(validationError("SCHEMA_VERSION_REQUIRED", "version", "version is required."));
  } else if (input.version !== schemaVersion) {
    errors.push(
      validationError(
        "SCHEMA_VERSION_UNSUPPORTED",
        "version",
        `version must be ${schemaVersion}.`,
        `Set version to "${schemaVersion}" for this schema package.`
      )
    );
  }

  if (!isRecord(input.composition)) {
    errors.push(validationError("SCHEMA_COMPOSITION_REQUIRED", "composition", "composition is required."));
  }

  if (input.props !== undefined && !isRecord(input.props)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", "props", "props must be an object."));
  }

  if (!isRecord(input.assets)) {
    errors.push(validationError("SCHEMA_ASSETS_REQUIRED", "assets", "assets must be an object."));
  }

  if (!Array.isArray(input.layers)) {
    errors.push(validationError("SCHEMA_LAYERS_REQUIRED", "layers", "layers must be an array."));
  }

  if (input.tracks !== undefined && !Array.isArray(input.tracks)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", "tracks", "tracks must be an array."));
  }

  if (input.audio !== undefined && !Array.isArray(input.audio)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", "audio", "audio must be an array."));
  }

  if (!Array.isArray(input.exports)) {
    errors.push(validationError("SCHEMA_EXPORTS_REQUIRED", "exports", "exports must be an array."));
  }
}

function validateCompositionTiming(value: unknown, errors: KavioError[]): CompositionInfo {
  if (!isRecord(value)) {
    return {};
  }

  const info: CompositionInfo = {};
  const width = requireInteger(value, "width", "composition.width", 1, 7680, errors);
  const height = requireInteger(value, "height", "composition.height", 1, 7680, errors);
  const fps = requireInteger(value, "fps", "composition.fps", 1, 120, errors);
  const durationFrames = requireInteger(value, "durationFrames", "composition.durationFrames", 1, undefined, errors);

  if (width !== undefined && height !== undefined && width * height > 7680 * 7680) {
    errors.push(
      validationError(
        "LIMIT_DIMENSIONS_EXCEEDED",
        "composition",
        "composition dimensions exceed the maximum supported canvas area.",
        "Use width and height values up to 7680 pixels."
      )
    );
  }

  if (fps !== undefined) {
    info.fps = fps;
    if (![24, 25, 30, 50, 60].includes(fps)) {
      errors.push(
        validationWarning(
          "SCHEMA_FPS_NONSTANDARD",
          "composition.fps",
          "fps is valid but non-standard.",
          "Use 24, 25, 30, 50, or 60 unless this template intentionally needs another frame rate."
        )
      );
    }
  }

  if (durationFrames !== undefined) {
    info.durationFrames = durationFrames;
  }

  optionalString(value, "background", "composition.background", errors);
  if (typeof value.background === "string") info.background = value.background;
  optionalEnum(value, "colorSpace", "composition.colorSpace", new Set(["srgb", "display-p3"]), errors);

  return info;
}

function validateProps(value: unknown, errors: KavioError[]): Map<string, PropInfo> {
  const props = new Map<string, PropInfo>();
  if (value === undefined || !isRecord(value)) {
    return props;
  }

  for (const [name, declaration] of Object.entries(value)) {
    const path = propertyPath("props", name);
    if (!PROP_NAME_PATTERN.test(name)) {
      errors.push(
        validationError(
          "PROP_INVALID_NAME",
          path,
          "prop names must start with a letter or underscore and contain only letters, numbers, underscores, or hyphens."
        )
      );
    }

    if (!isRecord(declaration)) {
      errors.push(validationError("PROP_INVALID_DECLARATION", path, "prop declaration must be an object."));
      continue;
    }

    const typeValue = declaration.type;
    if (typeof typeValue !== "string") {
      errors.push(validationError("PROP_REQUIRED_FIELD", propertyPath(path, "type"), "prop type is required."));
      continue;
    }

    if (!isPropType(typeValue)) {
      errors.push(
        validationError(
          "PROP_INVALID_TYPE",
          propertyPath(path, "type"),
          `prop type "${typeValue}" is not supported.`,
          "Use string, number, boolean, color, url, enum, or asset."
        )
      );
      continue;
    }

    const requiredValue = declaration.required;
    if (requiredValue !== undefined && typeof requiredValue !== "boolean") {
      errors.push(validationError("PROP_TYPE_MISMATCH", propertyPath(path, "required"), "prop required must be a boolean."));
    }

    let options: readonly unknown[] | undefined;
    if (typeValue === "enum") {
      if (!Array.isArray(declaration.options) || declaration.options.length === 0) {
        errors.push(
          validationError(
            "PROP_REQUIRED_FIELD",
            propertyPath(path, "options"),
            "enum props must declare at least one option."
          )
        );
      } else {
        options = declaration.options;
      }
    }

    if (declaration.default !== undefined) {
      validatePropValue(declaration.default, typeValue, propertyPath(path, "default"), options, errors);
    }

    if (declaration.maxLength !== undefined) {
      optionalInteger(declaration, "maxLength", propertyPath(path, "maxLength"), 1, undefined, errors);
    }

    const prop: PropInfo = {
      name,
      path,
      type: typeValue,
      hasDefault: declaration.default !== undefined,
      required: requiredValue === true
    };

    if (options !== undefined) {
      prop.options = options;
    }

    props.set(name, prop);
  }

  return props;
}

function validateAssets(value: unknown, errors: KavioError[]): Map<string, AssetInfo> {
  const assets = new Map<string, AssetInfo>();
  if (!isRecord(value)) {
    return assets;
  }

  for (const [id, asset] of Object.entries(value)) {
    const path = propertyPath("assets", id);
    if (!id) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", path, "asset id must not be empty."));
    }

    if (!isRecord(asset)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", path, "asset must be an object."));
      continue;
    }

    const typeValue = requireString(asset, "type", propertyPath(path, "type"), errors);
    requireString(asset, "src", propertyPath(path, "src"), errors);

    if (typeValue === undefined || !isAssetType(typeValue)) {
      if (typeValue !== undefined) {
        errors.push(
          validationError(
            "SCHEMA_INVALID_FIELD",
            propertyPath(path, "type"),
            `asset type "${typeValue}" is not supported.`,
            "Use video, image, audio, font, or subtitle."
          )
        );
      }
      continue;
    }

    const info: AssetInfo = { id, path, type: typeValue };
    if (typeValue === "font") {
      const family = requireString(asset, "family", propertyPath(path, "family"), errors);
      if (family !== undefined) {
        info.family = family;
      }
    }

    const start = optionalInteger(asset, "trimStartFrames", propertyPath(path, "trimStartFrames"), 0, undefined, errors);
    const end = optionalInteger(asset, "trimEndFrames", propertyPath(path, "trimEndFrames"), 0, undefined, errors, true);
    if (typeValue === "video" && asset.loop === true && end !== undefined)
      info.loopRange = {start:start ?? 0, end};
    optionalBoolean(asset, "loop", propertyPath(path, "loop"), errors);
    optionalString(asset, "checksum", propertyPath(path, "checksum"), errors);

    assets.set(id, info);
  }

  return assets;
}

function validateLayers(
  value: unknown,
  assets: ReadonlyMap<string, AssetInfo>,
  composition: CompositionInfo,
  errors: KavioError[]
): Map<string, LayerInfo> {
  const layers = new Map<string, LayerInfo>();
  const seenLayerIds = new Map<string, string>();
  if (!Array.isArray(value)) {
    return layers;
  }

  value.forEach((layer, index) => {
    const path = indexPath("layers", index);
    if (!isRecord(layer)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", path, "layer must be an object."));
      return;
    }

    const id = requireString(layer, "id", propertyPath(path, "id"), errors);
    const typeValue = requireString(layer, "type", propertyPath(path, "type"), errors);
    const startFrame = requireInteger(layer, "startFrame", propertyPath(path, "startFrame"), 0, undefined, errors);
    const durationFrames = requireInteger(layer, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);

    if (id !== undefined) {
      if (id.length === 0) {
        errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "id"), "layer id must not be empty."));
      }

      const firstPath = seenLayerIds.get(id);
      if (firstPath !== undefined) {
        errors.push(
          validationError(
            "SCHEMA_DUPLICATE_LAYER_ID",
            propertyPath(path, "id"),
            `duplicate layer id "${id}".`,
            `Layer ids must be unique. First seen at ${firstPath}.`
          )
        );
      } else {
        seenLayerIds.set(id, propertyPath(path, "id"));
      }
    }

    const layerInfo: LayerInfo | undefined = id !== undefined ? { id, path } : undefined;
    if (typeValue !== undefined) {
      if (isLayerType(typeValue)) {
        if (layerInfo !== undefined) {
          layerInfo.type = typeValue;
        }
        validateLayerByType(layer, typeValue, path, assets, errors);
      } else {
        errors.push(
          validationError(
            "SCHEMA_INVALID_FIELD",
            propertyPath(path, "type"),
            `layer type "${typeValue}" is not supported.`,
            "Use video, image, text, shape, or caption."
          )
        );
      }
    }

    if (layerInfo !== undefined) {
      layers.set(layerInfo.id, layerInfo);
    }

    validateFrameRange(path, startFrame, durationFrames, composition.durationFrames, errors);
    validateCommonLayerFields(layer, path, assets, errors);
  });

  return layers;
}

function validateLayerByType(
  layer: Record<string, unknown>,
  type: LayerType,
  path: string,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  switch (type) {
    case "video":
      validateAssetReference(layer.asset, propertyPath(path, "asset"), "video", assets, errors);
      optionalEnum(layer, "fit", propertyPath(path, "fit"), FIT_VALUES, errors);
      validateVideoCrop(layer.crop, propertyPath(path, "crop"), layer.durationFrames, errors);
      optionalBoolean(layer, "muted", propertyPath(path, "muted"), errors);
      optionalNumber(layer, "volume", propertyPath(path, "volume"), 0, 1, errors);
      const offset = optionalInteger(layer, "offsetFrames", propertyPath(path, "offsetFrames"), 0, undefined, errors);
      const loop = typeof layer.asset === "string" ? assets.get(layer.asset)?.loopRange : undefined;
      if (loop && loop.end <= loop.start + (offset ?? 0))
        errors.push(validationError("SCHEMA_INVALID_FIELD",propertyPath(path,"offsetFrames"),
          "Video loop trim end must follow the combined asset start and layer offset."));
      optionalBoolean(layer, "reverse", propertyPath(path, "reverse"), errors);
      optionalNumber(layer, "playbackRate", propertyPath(path, "playbackRate"), 0, undefined, errors);
      break;
    case "image":
      validateAssetReference(layer.asset, propertyPath(path, "asset"), "image", assets, errors);
      optionalEnum(layer, "fit", propertyPath(path, "fit"), FIT_VALUES, errors);
      break;
    case "text":
      requireString(layer, "text", propertyPath(path, "text"), errors);
      validateTextStyle(layer.style, propertyPath(path, "style"), assets, errors);
      validateTextMotion(layer.textMotion, propertyPath(path, "textMotion"), errors);
      break;
    case "shape":
      optionalEnum(layer, "shape", propertyPath(path, "shape"), new Set(["rect", "circle"]), errors);
      if (layer.shape === "circle") {
        if (!isCircleSize(layer.size))
          errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "size"), "A circle needs equal positive pixel width and height."));
        if (layer.radius !== undefined)
          errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "radius"), "A circle derives its radius from size. Remove radius."));
      }
      optionalString(layer, "fill", propertyPath(path, "fill"), errors);
      if (layer.gradient !== undefined && !isShapeGradient(layer.gradient))
        errors.push(validationError("SCHEMA_INVALID_FIELD",propertyPath(path,"gradient"),
          "Expected a linear or radial gradient with 2 to 16 strictly increasing hex color stops from 0 to 1."));
      validateStroke(layer.stroke, propertyPath(path, "stroke"), errors);
      optionalNumber(layer, "radius", propertyPath(path, "radius"), 0, undefined, errors);
      break;
    case "caption":
      validateCaptionSource(layer.source, propertyPath(path, "source"), assets, errors);
      validateTextStyle(layer.style, propertyPath(path, "style"), assets, errors);
      break;
  }
}

function validateCommonLayerFields(
  layer: Record<string, unknown>,
  path: string,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  validatePosition(layer.position, propertyPath(path, "position"), errors);
  validateSize(layer.size, propertyPath(path, "size"), errors);
  validateAnchor(layer.anchor, propertyPath(path, "anchor"), errors);
  optionalEnum(layer, "blendMode", propertyPath(path, "blendMode"), new Set(blendModes), errors);
  optionalNumber(layer, "opacity", propertyPath(path, "opacity"), 0, 1, errors);
  optionalNumber(layer, "rotation", propertyPath(path, "rotation"), undefined, undefined, errors);
  optionalNumber(layer, "scale", propertyPath(path, "scale"), 0, undefined, errors);
  optionalInteger(layer, "z", propertyPath(path, "z"), undefined, undefined, errors, true);
  optionalString(layer, "track", propertyPath(path, "track"), errors);
  validateKeyframes(layer.keyframes, propertyPath(path, "keyframes"), layer.durationFrames, errors);
  validateLayerMask(layer.mask, propertyPath(path, "mask"), assets, errors);

  if (Array.isArray(layer.effects)) {
    layer.effects.forEach((effect, index) => {
      const effectPath = indexPath(propertyPath(path, "effects"), index);
      if (!isRecord(effect)) {
        errors.push(validationError("SCHEMA_INVALID_FIELD", effectPath, "effect must be an object."));
        return;
      }
      const type = requireString(effect, "type", propertyPath(effectPath, "type"), errors);
      if (type === undefined) return;
      if (type === "blur") requireNumber(effect, "radius", propertyPath(effectPath, "radius"), 0, undefined, errors);
      else if (type === "tint") requireString(effect, "color", propertyPath(effectPath, "color"), errors);
      else if (["brightness", "contrast", "saturate"].includes(type))
        requireNumber(effect, "value", propertyPath(effectPath, "value"), 0, undefined, errors);
      else errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(effectPath, "type"), "Unsupported layer effect."));
    });
  } else if (layer.effects !== undefined) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "effects"), "effects must be an array."));
  }

  validateTransition(layer.transitionIn, propertyPath(path, "transitionIn"), errors);
  validateTransition(layer.transitionOut, propertyPath(path, "transitionOut"), errors);
}

function validateLayerMask(
  value: unknown,
  path: string,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  if (value === undefined || value === null) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "mask must be an object or null."));
    return;
  }

  optionalNumber(value, "opacity", propertyPath(path, "opacity"), 0, 1, errors);
  optionalBoolean(value, "invert", propertyPath(path, "invert"), errors);

  if (!isRecord(value.source)) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", propertyPath(path, "source"), "mask source is required."));
    return;
  }

  validateMaskSource(value.source, propertyPath(path, "source"), assets, errors);
}

function validateMaskSource(
  source: Record<string, unknown>,
  path: string,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  const kind = requireString(source, "kind", propertyPath(path, "kind"), errors);
  if (kind !== undefined && !MASK_SOURCE_KINDS.has(kind)) {
    errors.push(
      validationError(
        "SCHEMA_UNSUPPORTED_MASK_SOURCE",
        propertyPath(path, "kind"),
        `mask source kind "${kind}" is not supported.`,
        "Use shape, asset, or procedural for the current mask model."
      )
    );
    return;
  }

  validateMaskResolution(source.resolution, propertyPath(path, "resolution"), errors);

  if (kind === "shape") {
    optionalEnum(source, "shape", propertyPath(path, "shape"), MASK_SHAPES, errors);
    if (source.shape === undefined) {
      errors.push(validationError("SCHEMA_REQUIRED_FIELD", propertyPath(path, "shape"), "shape masks require shape."));
    }
    return;
  }

  if (kind === "asset") {
    validateAssetReference(source.asset, propertyPath(path, "asset"), "image", assets, errors);
    optionalEnum(source, "mode", propertyPath(path, "mode"), MASK_ASSET_MODES, errors);
    return;
  }

  if (kind === "procedural") {
    const type = requireString(source, "type", propertyPath(path, "type"), errors);
    if (type !== undefined && !PROCEDURAL_MASK_TYPES.has(type)) {
      errors.push(
        validationError(
          "SCHEMA_UNSUPPORTED_MASK_SOURCE",
          propertyPath(path, "type"),
          `procedural mask type "${type}" is not supported.`,
          "Use linearGradient, radialGradient, or scanlines until heavier fields are implemented."
        )
      );
    }
    requireInteger(source, "seed", propertyPath(path, "seed"), 0, undefined, errors);
    optionalEnum(source, "direction", propertyPath(path, "direction"), MASK_DIRECTIONS, errors);
    optionalNumber(source, "softness", propertyPath(path, "softness"), 0, 1, errors);
    optionalNumber(source, "frequency", propertyPath(path, "frequency"), 1, 256, errors);
  }
}

function validateMaskResolution(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "mask resolution must be an object."));
    return;
  }

  requireInteger(value, "width", propertyPath(path, "width"), 1, 4096, errors);
  requireInteger(value, "height", propertyPath(path, "height"), 1, 4096, errors);
}

function validateTextStyle(
  value: unknown,
  path: string,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "style must be an object."));
    return;
  }

  optionalString(value, "fontFamily", propertyPath(path, "fontFamily"), errors);
  optionalNumber(value, "fontSize", propertyPath(path, "fontSize"), 1, 2000, errors);
  optionalNumberOrString(value, "fontWeight", propertyPath(path, "fontWeight"), 1, 1000, errors);
  optionalString(value, "fontStyle", propertyPath(path, "fontStyle"), errors);
  optionalString(value, "color", propertyPath(path, "color"), errors);
  if (value.gradient !== undefined && !isShapeGradient(value.gradient))
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "gradient"),
      "Expected a linear or radial gradient with 2 to 16 strictly increasing hex color stops from 0 to 1."));
  optionalEnum(value, "align", propertyPath(path, "align"), TEXT_ALIGN_VALUES, errors);
  optionalEnum(value, "direction", propertyPath(path, "direction"), new Set(["ltr", "rtl"]), errors);
  optionalNumber(value, "lineHeight", propertyPath(path, "lineHeight"), 0, undefined, errors);
  optionalNumber(value, "letterSpacing", propertyPath(path, "letterSpacing"), undefined, undefined, errors);
  optionalInteger(value, "maxLines", propertyPath(path, "maxLines"), 0, undefined, errors);
  optionalInteger(value, "maxCharsPerLine", propertyPath(path, "maxCharsPerLine"), 1, undefined, errors);
  optionalBoolean(value, "wrap", propertyPath(path, "wrap"), errors);
  optionalString(value, "background", propertyPath(path, "background"), errors, true);
  optionalNumber(value, "padding", propertyPath(path, "padding"), 0, undefined, errors);
  validateStroke(value.stroke, propertyPath(path, "stroke"), errors);

  if (isRecord(value.shadow)) {
    optionalString(value.shadow, "color", propertyPath(propertyPath(path, "shadow"), "color"), errors);
    optionalNumber(value.shadow, "x", propertyPath(propertyPath(path, "shadow"), "x"), undefined, undefined, errors);
    optionalNumber(value.shadow, "y", propertyPath(propertyPath(path, "shadow"), "y"), undefined, undefined, errors);
    optionalNumber(value.shadow, "blur", propertyPath(propertyPath(path, "shadow"), "blur"), 0, undefined, errors);
  } else if (value.shadow !== undefined && value.shadow !== null) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "shadow"), "shadow must be an object or null."));
  }

  if (isRecord(value.highlight)) {
    optionalEnum(value.highlight, "mode", propertyPath(propertyPath(path, "highlight"), "mode"), new Set(["none", "word", "line"]), errors);
    optionalString(value.highlight, "color", propertyPath(propertyPath(path, "highlight"), "color"), errors);
    optionalNumber(value.highlight, "scale", propertyPath(propertyPath(path, "highlight"), "scale"), 0, undefined, errors);
  } else if (value.highlight !== undefined) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "highlight"), "highlight must be an object."));
  }

  const fontFamily = value.fontFamily;
  if (typeof fontFamily === "string") {
    validateRegisteredFont(fontFamily, propertyPath(path, "fontFamily"), assets, errors);
  }
}

function validateTextMotion(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "textMotion must be an object."));
    return;
  }

  const type = requireString(value, "type", propertyPath(path, "type"), errors);
  if (type !== undefined && !TEXT_MOTION_TYPES.has(type as KavioTextMotionType)) {
    errors.push(
      validationError(
        "SCHEMA_INVALID_FIELD",
        propertyPath(path, "type"),
        `textMotion type "${type}" is not supported.`,
        "Use typeOn, cascade, scramble, highlightSweep, or trackingIn."
      )
    );
  }

  optionalEnum(value, "split", propertyPath(path, "split"), TEXT_SPLIT_MODES, errors);
  optionalInteger(value, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
  validateEasing(value.easing, propertyPath(path, "easing"), errors);
  optionalInteger(value, "staggerFrames", propertyPath(path, "staggerFrames"), 0, undefined, errors);
  optionalEnum(value, "origin", propertyPath(path, "origin"), TEXT_MOTION_ORIGINS, errors);
  optionalInteger(value, "seed", propertyPath(path, "seed"), undefined, undefined, errors);
  optionalBoolean(value, "preserveLayout", propertyPath(path, "preserveLayout"), errors);
  optionalEnum(value, "direction", propertyPath(path, "direction"), TRANSITION_DIRECTIONS, errors);
  optionalNumber(value, "amount", propertyPath(path, "amount"), 0, undefined, errors);
  optionalNumber(value, "intensity", propertyPath(path, "intensity"), 0, undefined, errors);
  optionalString(value, "color", propertyPath(path, "color"), errors);
  validateTextRestingBox(value.restingBox, propertyPath(path, "restingBox"), errors);
}

function validateTextRestingBox(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "restingBox must be an object."));
    return;
  }

  optionalNumber(value, "width", propertyPath(path, "width"), 0, undefined, errors);
  optionalNumber(value, "height", propertyPath(path, "height"), 0, undefined, errors);
}

function validateStroke(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined || value === null) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "stroke must be an object or null."));
    return;
  }

  optionalString(value, "color", propertyPath(path, "color"), errors);
  optionalNumber(value, "width", propertyPath(path, "width"), 0, undefined, errors);
}

function validateCaptionSource(
  value: unknown,
  path: string,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", path, "caption source is required."));
    return;
  }

  const kind = requireString(value, "kind", propertyPath(path, "kind"), errors);
  if (kind !== undefined && !CAPTION_SOURCE_KINDS.has(kind)) {
    errors.push(
      validationError(
        "SCHEMA_INVALID_FIELD",
        propertyPath(path, "kind"),
        `caption source kind "${kind}" is not supported.`,
        "Use inline, vtt, srt, or asset."
      )
    );
  }

  if (kind === "inline") {
    if (!Array.isArray(value.cues)) {
      errors.push(validationError("SCHEMA_REQUIRED_FIELD", propertyPath(path, "cues"), "inline captions require cues."));
    } else {
      validateCaptionCues(value.cues, propertyPath(path, "cues"), errors);
    }
  } else if (kind === "vtt" || kind === "srt" || kind === "asset") {
    validateAssetReference(value.asset, propertyPath(path, "asset"), undefined, assets, errors);
  }
}

function validateCaptionCues(cues: unknown[], path: string, errors: KavioError[]): void {
  cues.forEach((cue, index) => {
    const cuePath = indexPath(path, index);
    if (!isRecord(cue)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", cuePath, "caption cue must be an object."));
      return;
    }

    const startFrame = requireInteger(cue, "startFrame", propertyPath(cuePath, "startFrame"), 0, undefined, errors);
    const endFrame = requireInteger(cue, "endFrame", propertyPath(cuePath, "endFrame"), 0, undefined, errors);
    requireString(cue, "text", propertyPath(cuePath, "text"), errors);
    if (startFrame !== undefined && endFrame !== undefined && endFrame <= startFrame) {
      errors.push(
        validationError(
          "SCHEMA_FRAME_RANGE_INVALID",
          cuePath,
          "caption cue endFrame must be greater than startFrame."
        )
      );
    }

    if (cue.words !== undefined) {
      if (!Array.isArray(cue.words)) {
        errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(cuePath, "words"), "caption words must be an array."));
      } else {
        validateCaptionWords(cue.words, propertyPath(cuePath, "words"), errors);
      }
    }
  });
}

function validateCaptionWords(words: unknown[], path: string, errors: KavioError[]): void {
  words.forEach((word, index) => {
    const wordPath = indexPath(path, index);
    if (!isRecord(word)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", wordPath, "caption word must be an object."));
      return;
    }

    const startFrame = requireInteger(word, "startFrame", propertyPath(wordPath, "startFrame"), 0, undefined, errors);
    const endFrame = requireInteger(word, "endFrame", propertyPath(wordPath, "endFrame"), 0, undefined, errors);
    requireString(word, "text", propertyPath(wordPath, "text"), errors);
    if (startFrame !== undefined && endFrame !== undefined && endFrame <= startFrame) {
      errors.push(
        validationError(
          "SCHEMA_FRAME_RANGE_INVALID",
          wordPath,
          "caption word endFrame must be greater than startFrame."
        )
      );
    }
  });
}

function validateTracks(
  value: unknown,
  layers: ReadonlyMap<string, LayerInfo>,
  composition: CompositionInfo,
  errors: KavioError[]
): void {
  if (value === undefined || !Array.isArray(value)) {
    return;
  }

  const seenTrackIds = new Map<string, string>();

  value.forEach((track, index) => {
    const path = indexPath("tracks", index);
    if (!isRecord(track)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", path, "track must be an object."));
      return;
    }

    const id = requireString(track, "id", propertyPath(path, "id"), errors);
    if (id !== undefined) {
      const firstPath = seenTrackIds.get(id);
      if (firstPath !== undefined) {
        errors.push(
          validationError(
            "SCHEMA_DUPLICATE_TRACK_ID",
            propertyPath(path, "id"),
            `duplicate track id "${id}".`,
            `Track ids must be unique. First seen at ${firstPath}.`
          )
        );
      } else {
        seenTrackIds.set(id, propertyPath(path, "id"));
      }
    }

    if (!Array.isArray(track.clips)) {
      errors.push(validationError("SCHEMA_REQUIRED_FIELD", propertyPath(path, "clips"), "track clips must be an array."));
      return;
    }

    validateTrackClips(track.clips, propertyPath(path, "clips"), layers, composition, errors);
  });
}

function validateTrackClips(
  clips: unknown[],
  path: string,
  layers: ReadonlyMap<string, LayerInfo>,
  composition: CompositionInfo,
  errors: KavioError[]
): void {
  const seenClipIds = new Map<string, string>();
  const windows: Array<{ path: string; startFrame: number; endFrame: number }> = [];
  let previousClip: TrackClipInfo | undefined;

  clips.forEach((clip, index) => {
    const clipPath = indexPath(path, index);
    if (!isRecord(clip)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", clipPath, "track clip must be an object."));
      return;
    }

    const id = requireString(clip, "id", propertyPath(clipPath, "id"), errors);
    const layerId = requireString(clip, "layerId", propertyPath(clipPath, "layerId"), errors);
    const startFrame = requireInteger(clip, "startFrame", propertyPath(clipPath, "startFrame"), 0, undefined, errors);
    const durationFrames = requireInteger(clip, "durationFrames", propertyPath(clipPath, "durationFrames"), 1, undefined, errors);

    if (id !== undefined) {
      const firstPath = seenClipIds.get(id);
      if (firstPath !== undefined) {
        errors.push(
          validationError(
            "SCHEMA_DUPLICATE_TRACK_CLIP_ID",
            propertyPath(clipPath, "id"),
            `duplicate track clip id "${id}".`,
            `Clip ids must be unique within a track. First seen at ${firstPath}.`
          )
        );
      } else {
        seenClipIds.set(id, propertyPath(clipPath, "id"));
      }
    }

    if (layerId !== undefined && !layers.has(layerId)) {
      errors.push(
        validationError(
          "SCHEMA_UNKNOWN_LAYER_REFERENCE",
          propertyPath(clipPath, "layerId"),
          `track clip references unknown layer "${layerId}".`
        )
      );
    }

    validateFrameRange(clipPath, startFrame, durationFrames, composition.durationFrames, errors);
    validateTransitionSeriesDefinition(clip.transitionFromPrevious, propertyPath(clipPath, "transitionFromPrevious"), errors);

    const clipInfo: TrackClipInfo = {
      startFrame,
      durationFrames
    };

    if (clip.transitionFromPrevious !== undefined) {
      if (index === 0 || previousClip === undefined) {
        errors.push(
          validationError(
            "TRANSITION_SERIES_PREVIOUS_REQUIRED",
            propertyPath(clipPath, "transitionFromPrevious"),
            "transitionFromPrevious requires a previous clip on the same track."
          )
        );
      } else {
        const duration = transitionSeriesDuration(clip.transitionFromPrevious);
        if (
          duration !== undefined &&
          previousClip.startFrame !== undefined &&
          previousClip.durationFrames !== undefined &&
          startFrame !== undefined &&
          durationFrames !== undefined
        ) {
          const start = startFrame;
          const end = start + duration;
          const previousEnd = previousClip.startFrame + previousClip.durationFrames;
          const nextEnd = startFrame + durationFrames;

          if (end > previousEnd || end > nextEnd) {
            errors.push(
              validationError(
                "TRANSITION_SERIES_OVERLAP_INVALID",
                propertyPath(clipPath, "transitionFromPrevious"),
                "transitionFromPrevious timing must fit inside the overlap between the previous clip and this clip.",
                "Set this clip to start before the previous clip ends, or shorten timing.durationFrames."
              )
            );
          }

          windows.push({ path: propertyPath(clipPath, "transitionFromPrevious"), startFrame: start, endFrame: end });
        }
      }
    }

    previousClip = clipInfo;
  });

  validateTrackTransitionConflicts(windows, errors);
}

function validateTrackTransitionConflicts(
  windows: Array<{ path: string; startFrame: number; endFrame: number }>,
  errors: KavioError[]
): void {
  const sorted = [...windows].sort((left, right) => left.startFrame - right.startFrame || left.endFrame - right.endFrame);
  let previous: { path: string; endFrame: number } | undefined;

  for (const window of sorted) {
    if (previous !== undefined && window.startFrame < previous.endFrame) {
      errors.push(
        validationError(
          "TRANSITION_SERIES_CONFLICT",
          window.path,
          "transitionFromPrevious overlaps another transition window on the same track.",
          `Adjust timing so this transition starts at or after frame ${previous.endFrame}.`
        )
      );
    }

    if (previous === undefined || window.endFrame > previous.endFrame) {
      previous = { path: window.path, endFrame: window.endFrame };
    }
  }
}

function validateTransitionSeriesDefinition(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "transitionFromPrevious must be an object."));
    return;
  }

  validateTransitionPresentation(value.presentation, propertyPath(path, "presentation"), errors);
  validateTransitionTiming(value.timing, propertyPath(path, "timing"), errors);
}

function validateTransitionPresentation(value: unknown, path: string, errors: KavioError[]): void {
  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", path, "transition presentation is required."));
    return;
  }

  const type = requireString(value, "type", propertyPath(path, "type"), errors);
  if (type !== undefined && !TRANSITION_TYPES.has(type as KavioTransitionType)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "type"), "type has an unsupported value."));
  }
  optionalEnum(value, "direction", propertyPath(path, "direction"), TRANSITION_DIRECTIONS, errors);
  optionalEnum(value, "axis", propertyPath(path, "axis"), TRANSITION_AXES, errors);
  optionalEnum(value, "shape", propertyPath(path, "shape"), TRANSITION_SHAPES, errors);
  optionalEnum(value, "corner", propertyPath(path, "corner"), TRANSITION_CORNERS, errors);
  optionalString(value, "color", propertyPath(path, "color"), errors);
  optionalNumber(value, "amount", propertyPath(path, "amount"), 0, undefined, errors);
  optionalNumber(value, "intensity", propertyPath(path, "intensity"), 0, undefined, errors);
  optionalInteger(value, "rows", propertyPath(path, "rows"), 1, 32, errors);
  optionalInteger(value, "columns", propertyPath(path, "columns"), 1, 32, errors);
}

function validateTransitionTiming(value: unknown, path: string, errors: KavioError[]): void {
  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", path, "transition timing is required."));
    return;
  }

  const type = requireString(value, "type", propertyPath(path, "type"), errors);
  if (type !== undefined && type !== "tween") {
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "type"), "transition timing type has an unsupported value."));
  }
  requireInteger(value, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
  validateEasing(value.easing, propertyPath(path, "easing"), errors);
}

function transitionSeriesDuration(value: unknown): number | undefined {
  if (!isRecord(value) || !isRecord(value.timing)) {
    return undefined;
  }

  const durationFrames = value.timing.durationFrames;
  return isInteger(durationFrames) && durationFrames >= 1 ? durationFrames : undefined;
}

function validateAudio(
  value: unknown,
  assets: ReadonlyMap<string, AssetInfo>,
  composition: CompositionInfo,
  errors: KavioError[]
): void {
  if (value === undefined || !Array.isArray(value)) {
    return;
  }

  let envelopeKeys = 0;
  value.forEach((track, index) => {
    const path = indexPath("audio", index);
    if (!isRecord(track)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", path, "audio track must be an object."));
      return;
    }

    optionalString(track, "id", propertyPath(path, "id"), errors);
    validateAssetReference(track.asset, propertyPath(path, "asset"), "audio", assets, errors);
    optionalEnum(track, "role", propertyPath(path, "role"), AUDIO_ROLES, errors);

    const startFrame = optionalInteger(track, "startFrame", propertyPath(path, "startFrame"), 0, undefined, errors);
    const durationFrames = optionalInteger(track, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
    validateFrameRange(path, startFrame, durationFrames, composition.durationFrames, errors);

    optionalInteger(track, "offsetFrames", propertyPath(path, "offsetFrames"), 0, undefined, errors);
    optionalNumber(track, "volume", propertyPath(path, "volume"), 0, 1, errors);
    optionalNumber(track, "pan", propertyPath(path, "pan"), -1, 1, errors);
    if (track.volumeEnvelope !== undefined) {
      const keys = track.volumeEnvelope;
      const base = propertyPath(path,"volumeEnvelope");
      if (!Array.isArray(keys) || keys.length < 1 || keys.length > 64) {
        errors.push(validationError("SCHEMA_INVALID_FIELD",base,"Expected 1 to 64 local volume keys."));
      } else {
        envelopeKeys += keys.length;
        if (envelopeKeys > 512) {
          errors.push(validationError("SCHEMA_INVALID_FIELD",base,"Audio volume automation exceeds 512 keys per mix."));
          return;
        }
        let last = -1;
        keys.forEach((key,i) => {
          const at = indexPath(base,i);
          if (!isRecord(key) || Object.keys(key).some(name => name !== "frame" && name !== "value")) {
            errors.push(validationError("SCHEMA_INVALID_FIELD",at,"Each volume key requires only frame and value."));
            return;
          }
          if (!isInteger(key.frame) || !Number.isSafeInteger(key.frame) || key.frame <= last ||
              (durationFrames !== undefined && key.frame > durationFrames)) {
            errors.push(validationError("SCHEMA_INVALID_FIELD",propertyPath(at,"frame"),"Use strictly increasing local frames from zero through the track end."));
          } else last = key.frame;
          if (typeof key.value !== "number" || !Number.isFinite(key.value) || key.value < 0 || key.value > 1)
            errors.push(validationError("SCHEMA_INVALID_FIELD",propertyPath(at,"value"),"Volume gain must be between zero and one."));
        });
      }
    }
    optionalInteger(track, "fadeInFrames", propertyPath(path, "fadeInFrames"), 0, undefined, errors);
    optionalInteger(track, "fadeOutFrames", propertyPath(path, "fadeOutFrames"), 0, undefined, errors);
    optionalBoolean(track, "loop", propertyPath(path, "loop"), errors);
  });
}

function validateExports(
  value: unknown,
  layers: ReadonlyMap<string, LayerInfo>,
  assets: ReadonlyMap<string, AssetInfo>,
  composition: CompositionInfo,
  errors: KavioError[]
): void {
  if (!Array.isArray(value)) {
    return;
  }

  if (value.length === 0) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", "exports", "exports must contain at least one preset."));
  }

  value.forEach((exportPreset, index) => {
    const path = indexPath("exports", index);
    if (!isRecord(exportPreset)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", path, "export preset must be an object."));
      return;
    }

    requireString(exportPreset, "name", propertyPath(path, "name"), errors);
    const format = requireString(exportPreset, "format", propertyPath(path, "format"), errors);
    requireInteger(exportPreset, "width", propertyPath(path, "width"), 1, 7680, errors);
    requireInteger(exportPreset, "height", propertyPath(path, "height"), 1, 7680, errors);
    optionalInteger(exportPreset, "fps", propertyPath(path, "fps"), 1, 120, errors);
    optionalInteger(exportPreset, "frame", propertyPath(path, "frame"), 0, undefined, errors);
    if (exportPreset.frame !== undefined) {
      if (format !== undefined && isExportFormat(format) && format !== "png") {
        errors.push(
          validationError(
            "SCHEMA_INVALID_FIELD",
            propertyPath(path, "frame"),
            `frame is only supported for still-image exports, not ${format}.`,
            "Remove frame, or use the png export format."
          )
        );
      } else if (
        typeof exportPreset.frame === "number" &&
        composition.durationFrames !== undefined &&
        exportPreset.frame >= composition.durationFrames
      ) {
        errors.push(
          validationError(
            "SCHEMA_INVALID_FIELD",
            propertyPath(path, "frame"),
            `frame ${exportPreset.frame} is outside the composition duration of ${composition.durationFrames} frames.`,
            "Choose a frame between 0 and durationFrames - 1."
          )
        );
      }
    }
    optionalString(exportPreset, "bitrate", propertyPath(path, "bitrate"), errors);
    optionalInteger(exportPreset, "crf", propertyPath(path, "crf"), 0, 63, errors);
    optionalString(exportPreset, "audioCodec", propertyPath(path, "audioCodec"), errors);
    optionalString(exportPreset, "audioBitrate", propertyPath(path, "audioBitrate"), errors);
    optionalNumber(exportPreset, "loudnessLufs", propertyPath(path, "loudnessLufs"), undefined, undefined, errors);
    optionalString(exportPreset, "background", propertyPath(path, "background"), errors, true);

    if (format !== undefined && !isExportFormat(format)) {
      errors.push(
        validationError(
          "SCHEMA_INVALID_FIELD",
          propertyPath(path, "format"),
          `export format "${format}" is not supported.`,
          "Use mp4, webm, mov, gif, png-sequence, or png."
        )
      );
    }

    validateExportCodec(exportPreset, path, format, errors);
    if ((exportPreset.background ?? composition.background) === "transparent" &&
        (exportPreset.codec === "av1" || exportPreset.codec === "hevc")) {
      errors.push(validationError("SCHEMA_UNSUPPORTED_EXPORT_BACKGROUND", propertyPath(path, "background"),
        `Transparent output is unsupported for ${exportPreset.codec}.`, "Use VP9 WebM or ProRes MOV for alpha output."));
    } else {
      validateExportBackground(exportPreset, path, format, errors);
    }
    validateLayerOverrides(exportPreset.layerOverrides, propertyPath(path, "layerOverrides"), layers, assets, composition, errors);
  });
}

function validateExportCodec(
  exportPreset: Record<string, unknown>,
  path: string,
  format: string | undefined,
  errors: KavioError[]
): void {
  const codec = exportPreset.codec;
  if (codec === undefined) {
    return;
  }

  if (typeof codec !== "string") {
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "codec"), "export codec must be a string."));
    return;
  }

  if (!isExportFormat(format)) {
    return;
  }

  const allowedCodecsByFormat: Record<ExportFormat, readonly string[]> = {
    mp4: ["h264", "hevc", "av1"],
    webm: ["vp9", "av1"],
    mov: ["prores", "hevc"],
    gif: [],
    "png-sequence": [],
    png: []
  };
  const allowed = allowedCodecsByFormat[format];
  if (!allowed.includes(codec)) {
    errors.push(
      validationError(
        "SCHEMA_UNSUPPORTED_EXPORT_CODEC",
        propertyPath(path, "codec"),
        `codec "${codec}" is not supported for ${format} exports.`,
        allowed.length > 0 ? `Use ${allowed.join(" or ")} for ${format}.` : `Remove codec for ${format} exports.`
      )
    );
  }
}

function validateExportBackground(
  exportPreset: Record<string, unknown>,
  path: string,
  format: string | undefined,
  errors: KavioError[]
): void {
  if (exportPreset.background !== "transparent" || !isExportFormat(format)) {
    return;
  }

  if (format !== "webm" && format !== "mov" && format !== "png-sequence" && format !== "png") {
    errors.push(
      validationError(
        "SCHEMA_UNSUPPORTED_EXPORT_BACKGROUND",
        propertyPath(path, "background"),
        `transparent background is not supported for ${format} exports.`,
        "Use webm, mov, png-sequence, or png for alpha output."
      )
    );
  }
}

function validateLayerOverrides(
  value: unknown,
  path: string,
  layers: ReadonlyMap<string, LayerInfo>,
  assets: ReadonlyMap<string, AssetInfo>,
  composition: CompositionInfo,
  errors: KavioError[]
): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "layerOverrides must be an object."));
    return;
  }

  for (const [layerId, override] of Object.entries(value)) {
    const overridePath = propertyPath(path, layerId);
    if (!layers.has(layerId)) {
      errors.push(
        validationError(
          "SCHEMA_UNKNOWN_LAYER_REFERENCE",
          overridePath,
          `layer override references unknown layer "${layerId}".`
        )
      );
    }

    if (!isRecord(override)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", overridePath, "layer override must be an object."));
      continue;
    }

    const startFrame = optionalInteger(override, "startFrame", propertyPath(overridePath, "startFrame"), 0, undefined, errors);
    const durationFrames = optionalInteger(
      override,
      "durationFrames",
      propertyPath(overridePath, "durationFrames"),
      1,
      undefined,
      errors
    );
    validateFrameRange(overridePath, startFrame, durationFrames, composition.durationFrames, errors);
    validatePosition(override.position, propertyPath(overridePath, "position"), errors);
    validateSize(override.size, propertyPath(overridePath, "size"), errors);
    validateAnchor(override.anchor, propertyPath(overridePath, "anchor"), errors);
    if (override.style !== undefined) {
      const type = layers.get(layerId)?.type;
      const stylePath = propertyPath(overridePath, "style");
      if (type === "text" || type === "caption") validateTextStyle(override.style, stylePath, assets, errors);
      else errors.push(validationError("SCHEMA_INVALID_FIELD", stylePath, "Only text and caption layers support style overrides."));
    }
    validateVideoCrop(override.crop, propertyPath(overridePath, "crop"), durationFrames, errors);
  }
}

function validateVideoCrop(value: unknown, path: string, layerDuration: unknown, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "crop must be an object."));
    return;
  }

  const mode = requireString(value, "mode", propertyPath(path, "mode"), errors);
  if (mode !== undefined && mode !== "center" && mode !== "subject") {
    errors.push(
      validationError(
        "SCHEMA_INVALID_FIELD",
        propertyPath(path, "mode"),
        `crop mode "${mode}" is not supported.`,
        'Use "center" or "subject".'
      )
    );
  }

  if (mode === "center") {
    return;
  }

  const x = optionalNumber(value, "x", propertyPath(path, "x"), 0, 1, errors);
  const y = optionalNumber(value, "y", propertyPath(path, "y"), 0, 1, errors);
  optionalInteger(value, "smoothingFrames", propertyPath(path, "smoothingFrames"), 0, undefined, errors);
  optionalString(value, "source", propertyPath(path, "source"), errors);

  if (value.keyframes !== undefined) {
    if (!Array.isArray(value.keyframes)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "keyframes"), "crop keyframes must be an array."));
    } else {
      validateCropKeyframes(value.keyframes, propertyPath(path, "keyframes"), layerDuration, errors);
    }
  }

  if (mode === "subject" && x === undefined && y === undefined && !Array.isArray(value.keyframes)) {
    errors.push(
      validationError(
        "SCHEMA_REQUIRED_FIELD",
        path,
        "subject crop must declare x/y or at least one keyframe.",
        "Use normalized subject coordinates from 0 to 1."
      )
    );
  }
}

function validateCropKeyframes(value: unknown[], path: string, layerDuration: unknown, errors: KavioError[]): void {
  let previousFrame = -1;
  const duration = isInteger(layerDuration) && layerDuration >= 1 ? layerDuration : undefined;

  value.forEach((keyframe, index) => {
    const keyframePath = indexPath(path, index);
    if (!isRecord(keyframe)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", keyframePath, "crop keyframe must be an object."));
      return;
    }

    const frame = requireInteger(keyframe, "frame", propertyPath(keyframePath, "frame"), 0, undefined, errors);
    requireNumber(keyframe, "x", propertyPath(keyframePath, "x"), 0, 1, errors);
    requireNumber(keyframe, "y", propertyPath(keyframePath, "y"), 0, 1, errors);
    optionalString(keyframe, "easing", propertyPath(keyframePath, "easing"), errors);

    if (frame !== undefined) {
      if (frame <= previousFrame) {
        errors.push(
          validationError(
            "SCHEMA_KEYFRAMES_UNSORTED",
            propertyPath(keyframePath, "frame"),
            "crop keyframes must be sorted by increasing frame."
          )
        );
      }
      if (duration !== undefined && frame >= duration) {
        errors.push(
          validationError(
            "SCHEMA_FRAME_RANGE_INVALID",
            propertyPath(keyframePath, "frame"),
            "crop keyframe frame must be inside the layer duration."
          )
        );
      }
      previousFrame = frame;
    }
  });
}

function validateKeyframes(
  value: unknown,
  path: string,
  layerDuration: unknown,
  errors: KavioError[]
): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "keyframes must be an object."));
    return;
  }

  const duration = isInteger(layerDuration) && layerDuration >= 1 ? layerDuration : undefined;
  for (const [property, frames] of Object.entries(value)) {
    const propertyPathValue = propertyPath(path, property);
    if (!isAnimatableProperty(property)) {
      errors.push(
        validationError(
          "SCHEMA_INVALID_KEYFRAME_PROPERTY",
          propertyPathValue,
          `"${property}" is not an MVP animatable property.`,
          "Use opacity, x, y, scale, or rotation."
        )
      );
      continue;
    }

    if (!Array.isArray(frames)) {
      errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPathValue, "keyframe track must be an array."));
      continue;
    }

    let previousFrame: number | undefined;
    frames.forEach((keyframe, index) => {
      const keyframePath = indexPath(propertyPathValue, index);
      if (!isRecord(keyframe)) {
        errors.push(validationError("SCHEMA_INVALID_FIELD", keyframePath, "keyframe must be an object."));
        return;
      }

      const frame = requireInteger(keyframe, "frame", propertyPath(keyframePath, "frame"), 0, duration, errors);
      validateKeyframeValue(keyframe.value, property, propertyPath(keyframePath, "value"), errors);
      validateEasing(keyframe.easing, propertyPath(keyframePath, "easing"), errors);
      validateTiming(keyframe.timing, propertyPath(keyframePath, "timing"), errors);

      if (frame !== undefined && previousFrame !== undefined && frame <= previousFrame) {
        errors.push(
          validationError(
            "SCHEMA_KEYFRAMES_UNSORTED",
            propertyPath(keyframePath, "frame"),
            "keyframes must be sorted by increasing frame.",
            "Sort keyframes by local frame and remove duplicate frame values."
          )
        );
      }

      if (frame !== undefined) {
        previousFrame = frame;
      }
    });
  }
}

function validateKeyframeValue(value: unknown, property: AnimatableProperty, path: string, errors: KavioError[]): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push(validationError("SCHEMA_KEYFRAME_VALUE_TYPE", path, `${property} keyframe value must be a finite number.`));
    return;
  }

  if (property === "opacity" && (value < 0 || value > 1)) {
    errors.push(validationError("SCHEMA_KEYFRAME_VALUE_RANGE", path, "opacity keyframe value must be between 0 and 1."));
  }

  if (property === "scale" && value < 0) {
    errors.push(validationError("SCHEMA_KEYFRAME_VALUE_RANGE", path, "scale keyframe value must be greater than or equal to 0."));
  }
}

function validateEasing(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (typeof value !== "string") {
    errors.push(validationError("SCHEMA_INVALID_EASING", path, "easing must be a string."));
    return;
  }

  if (EASING_VALUES.has(value) || CUBIC_BEZIER_PATTERN.test(value)) {
    return;
  }

  errors.push(
    validationError(
      "SCHEMA_INVALID_EASING",
      path,
      `easing "${value}" is not supported.`,
      "Use a named deterministic easing or cubic-bezier(x1,y1,x2,y2)."
    )
  );
}

function validateTiming(value: unknown, path: string, errors: KavioError[], depth = 0): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_TIMING", path, "timing must be an object."));
    return;
  }

  if (depth > 6) {
    errors.push(validationError("SCHEMA_INVALID_TIMING", path, "timing objects must not be nested more than six levels deep."));
    return;
  }

  const type = requireString(value, "type", propertyPath(path, "type"), errors);
  if (type === undefined) {
    return;
  }

  if (!TIMING_TYPES.has(type as KavioTimingType)) {
    errors.push(validationError("SCHEMA_INVALID_TIMING", propertyPath(path, "type"), `timing type "${type}" is not supported.`));
    return;
  }

  switch (type) {
    case "tween":
      optionalInteger(value, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
      validateEasing(value.easing, propertyPath(path, "easing"), errors);
      break;
    case "spring":
      optionalInteger(value, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
      optionalNumber(value, "stiffness", propertyPath(path, "stiffness"), 0, undefined, errors);
      optionalNumber(value, "damping", propertyPath(path, "damping"), 0, undefined, errors);
      optionalNumber(value, "mass", propertyPath(path, "mass"), 0, undefined, errors);
      validatePositiveTimingNumber(value.stiffness, propertyPath(path, "stiffness"), errors);
      validatePositiveTimingNumber(value.damping, propertyPath(path, "damping"), errors);
      validatePositiveTimingNumber(value.mass, propertyPath(path, "mass"), errors);
      optionalNumber(value, "restSpeed", propertyPath(path, "restSpeed"), 0, undefined, errors);
      optionalNumber(value, "bounce", propertyPath(path, "bounce"), 0, 1, errors);
      break;
    case "steps":
      optionalInteger(value, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
      requireInteger(value, "steps", propertyPath(path, "steps"), 1, undefined, errors);
      optionalEnum(value, "direction", propertyPath(path, "direction"), new Set(["start", "end"]), errors);
      break;
    case "sequence":
      validateSequenceTiming(value.segments, propertyPath(path, "segments"), errors, depth);
      break;
    case "stagger":
      validateTiming(value.timing, propertyPath(path, "timing"), errors, depth + 1);
      requireInteger(value, "childCount", propertyPath(path, "childCount"), 1, undefined, errors);
      requireInteger(value, "eachFrames", propertyPath(path, "eachFrames"), 0, undefined, errors);
      optionalInteger(value, "childIndex", propertyPath(path, "childIndex"), 0, undefined, errors);
      optionalEnum(value, "from", propertyPath(path, "from"), new Set(["start", "center", "end"]), errors);
      if (
        isInteger(value.childCount) &&
        isInteger(value.childIndex) &&
        value.childIndex >= value.childCount
      ) {
        errors.push(
          validationError(
            "SCHEMA_INVALID_TIMING",
            propertyPath(path, "childIndex"),
            "stagger childIndex must be lower than childCount."
          )
        );
      }
      break;
  }
}

function validatePositiveTimingNumber(value: unknown, path: string, errors: KavioError[]): void {
  if (value === 0) {
    errors.push(validationError("SCHEMA_INVALID_TIMING", path, "timing value must be greater than 0."));
  }
}

function validateSequenceTiming(value: unknown, path: string, errors: KavioError[], depth: number): void {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(validationError("SCHEMA_INVALID_TIMING", path, "sequence timing must include at least one segment."));
    return;
  }

  value.forEach((segment, index) => {
    const segmentPath = indexPath(path, index);
    if (!isRecord(segment)) {
      errors.push(validationError("SCHEMA_INVALID_TIMING", segmentPath, "sequence segment must be an object."));
      return;
    }

    requireInteger(segment, "durationFrames", propertyPath(segmentPath, "durationFrames"), 1, undefined, errors);
    validateTiming(segment.timing, propertyPath(segmentPath, "timing"), errors, depth + 1);
    optionalNumber(segment, "from", propertyPath(segmentPath, "from"), undefined, undefined, errors);
    optionalNumber(segment, "to", propertyPath(segmentPath, "to"), undefined, undefined, errors);
  });
}

function timingProvidesDuration(value: unknown): boolean {
  if (!isRecord(value) || typeof value.type !== "string") {
    return false;
  }

  switch (value.type) {
    case "tween":
    case "spring":
    case "steps":
      return isInteger(value.durationFrames) && value.durationFrames >= 1;
    case "sequence":
      return (
        Array.isArray(value.segments) &&
        value.segments.length > 0 &&
        value.segments.every((segment) => isRecord(segment) && isInteger(segment.durationFrames) && segment.durationFrames >= 1)
      );
    case "stagger":
      return timingProvidesDuration(value.timing);
    default:
      return false;
  }
}

function validateInterpolations(input: unknown, props: ReadonlyMap<string, PropInfo>, errors: KavioError[]): void {
  walkStrings(input, "", (value, path) => {
    const matches = [...value.matchAll(PLACEHOLDER_PATTERN)];
    const hasInterpolationSyntax = value.includes("{{") || value.includes("}}");
    if (!hasInterpolationSyntax) {
      return;
    }

    if (matches.length === 0) {
      errors.push(
        validationError(
          "PROP_UNRESOLVED",
          path,
          "string contains unresolved prop interpolation syntax.",
          "Use placeholders like {{propName}} and declare the prop in props."
        )
      );
      return;
    }

    const stripped = value.replace(PLACEHOLDER_PATTERN, "");
    if (stripped.includes("{{") || stripped.includes("}}")) {
      errors.push(
        validationError(
          "PROP_UNRESOLVED",
          path,
          "string contains unresolved prop interpolation syntax.",
          "Check for unmatched braces or nested placeholders."
        )
      );
    }

    for (const match of matches) {
      const rawName = match[1];
      const propName = rawName?.trim() ?? "";
      if (!PROP_NAME_PATTERN.test(propName)) {
        errors.push(
          validationError(
            "PROP_UNRESOLVED",
            path,
            `prop placeholder "{{${rawName ?? ""}}}" is not a valid prop name.`
          )
        );
        continue;
      }

      const prop = props.get(propName);
      if (prop === undefined) {
        errors.push(
          validationError(
            "PROP_UNDECLARED_PLACEHOLDER",
            path,
            `placeholder references undeclared prop "${propName}".`,
            `Declare props.${propName} or remove the placeholder.`
          )
        );
        continue;
      }

      const allowedTypes = allowedPropTypesForPath(path, value, match[0]);
      if (allowedTypes !== undefined && !allowedTypes.has(prop.type)) {
        errors.push(
          validationError(
            "PROP_TYPE_MISMATCH",
            path,
            `prop "${propName}" has type ${prop.type}, which is not valid for this field.`,
            `Use a prop of type ${Array.from(allowedTypes).join(" or ")} here.`
          )
        );
      }
    }
  });
}

function allowedPropTypesForPath(path: string, value: string, placeholder: string): ReadonlySet<PropType> | undefined {
  const isFullPlaceholder = value.trim() === placeholder;
  if (path.endsWith(".src") && path.startsWith("assets.")) {
    return new Set(["url", "string"]);
  }

  if (path.endsWith(".asset")) {
    return new Set(["asset", "string"]);
  }

  if (
    path.endsWith(".fill") ||
    path.endsWith(".background") ||
    path.endsWith(".color") ||
    path.endsWith(".stroke.color") ||
    path.endsWith(".shadow.color") ||
    path.endsWith(".highlight.color")
  ) {
    return new Set(["color", "string"]);
  }

  if (
    isFullPlaceholder &&
    (path.endsWith(".x") ||
      path.endsWith(".y") ||
      path.endsWith(".width") ||
      path.endsWith(".height") ||
      path.endsWith(".fontSize") ||
      path.endsWith(".fontWeight") ||
      path.endsWith(".lineHeight") ||
      path.endsWith(".letterSpacing") ||
      path.endsWith(".padding") ||
      path.endsWith(".radius"))
  ) {
    return new Set(["number"]);
  }

  return new Set(["string", "url", "color", "enum", "asset"]);
}

function validatePropValue(
  value: unknown,
  type: PropType,
  path: string,
  options: readonly unknown[] | undefined,
  errors: KavioError[]
): void {
  switch (type) {
    case "string":
    case "color":
    case "url":
    case "asset":
      if (typeof value !== "string") {
        errors.push(validationError("PROP_TYPE_MISMATCH", path, `default value for ${type} prop must be a string.`));
      }
      break;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push(validationError("PROP_TYPE_MISMATCH", path, "default value for number prop must be a finite number."));
      }
      break;
    case "boolean":
      if (typeof value !== "boolean") {
        errors.push(validationError("PROP_TYPE_MISMATCH", path, "default value for boolean prop must be a boolean."));
      }
      break;
    case "enum":
      if (options !== undefined && !options.includes(value)) {
        errors.push(validationError("PROP_TYPE_MISMATCH", path, "default value for enum prop must be one of its options."));
      }
      break;
  }
}

function validateAssetReference(
  value: unknown,
  path: string,
  expectedType: AssetType | undefined,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  if (typeof value !== "string") {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", path, "asset reference is required."));
    return;
  }

  const asset = assets.get(value);
  if (asset === undefined) {
    errors.push(validationError("SCHEMA_UNKNOWN_ASSET_REFERENCE", path, `unknown asset reference "${value}".`));
    return;
  }

  if (expectedType !== undefined && asset.type !== expectedType) {
    errors.push(
      validationError(
        "SCHEMA_ASSET_TYPE_MISMATCH",
        path,
        `asset "${value}" has type ${asset.type}; expected ${expectedType}.`,
        `Use a ${expectedType} asset id here or change ${asset.path}.type.`
      )
    );
  }
}

function validateFrameRange(
  path: string,
  startFrame: number | undefined,
  durationFrames: number | undefined,
  compositionDuration: number | undefined,
  errors: KavioError[]
): void {
  if (startFrame === undefined || durationFrames === undefined) {
    return;
  }

  if (!Number.isSafeInteger(startFrame + durationFrames)) {
    errors.push(validationError("SCHEMA_FRAME_RANGE_INVALID", path, "frame range exceeds safe integer limits."));
    return;
  }

  if (compositionDuration !== undefined && startFrame + durationFrames > compositionDuration) {
    errors.push(
      validationError(
        "SCHEMA_FRAME_RANGE_INVALID",
        path,
        "frame range extends beyond composition.durationFrames.",
        "Set startFrame + durationFrames to be less than or equal to composition.durationFrames."
      )
    );
  }
}

function validatePosition(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "position must be an object."));
    return;
  }

  optionalCoordinate(value, "x", propertyPath(path, "x"), errors);
  optionalCoordinate(value, "y", propertyPath(path, "y"), errors);
}

function validateSize(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "size must be an object."));
    return;
  }

  optionalCoordinate(value, "width", propertyPath(path, "width"), errors);
  optionalCoordinate(value, "height", propertyPath(path, "height"), errors);
}

function validateAnchor(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined) {
    return;
  }

  if (typeof value === "string") {
    if (!ANCHOR_VALUES.has(value)) {
      errors.push(
        validationError(
          "SCHEMA_INVALID_FIELD",
          path,
          `anchor "${value}" is not supported.`,
          "Use a named anchor or {x,y} fractions."
        )
      );
    }
    return;
  }

  if (isRecord(value)) {
    requireNumber(value, "x", propertyPath(path, "x"), 0, 1, errors);
    requireNumber(value, "y", propertyPath(path, "y"), 0, 1, errors);
    return;
  }

  errors.push(validationError("SCHEMA_INVALID_FIELD", path, "anchor must be a string or an {x,y} object."));
}

function validateTransition(value: unknown, path: string, errors: KavioError[]): void {
  if (value === undefined || value === null) {
    return;
  }

  if (!isRecord(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, "transition must be an object or null."));
    return;
  }

  const type = requireString(value, "type", propertyPath(path, "type"), errors);
  if (type !== undefined && !TRANSITION_TYPES.has(type as KavioTransitionType)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", propertyPath(path, "type"), "type has an unsupported value."));
  }
  if (value.timing === undefined) {
    requireInteger(value, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
  } else {
    optionalInteger(value, "durationFrames", propertyPath(path, "durationFrames"), 1, undefined, errors);
    validateTiming(value.timing, propertyPath(path, "timing"), errors);
    if (value.durationFrames === undefined && !timingProvidesDuration(value.timing)) {
      errors.push(
        validationError(
          "SCHEMA_REQUIRED_FIELD",
          propertyPath(path, "durationFrames"),
          "transition durationFrames is required when timing does not declare a duration."
        )
      );
    }
  }
  optionalEnum(value, "direction", propertyPath(path, "direction"), TRANSITION_DIRECTIONS, errors);
  optionalEnum(value, "axis", propertyPath(path, "axis"), TRANSITION_AXES, errors);
  optionalEnum(value, "shape", propertyPath(path, "shape"), TRANSITION_SHAPES, errors);
  optionalEnum(value, "corner", propertyPath(path, "corner"), TRANSITION_CORNERS, errors);
  optionalString(value, "color", propertyPath(path, "color"), errors);
  optionalNumber(value, "amount", propertyPath(path, "amount"), 0, undefined, errors);
  optionalNumber(value, "intensity", propertyPath(path, "intensity"), 0, undefined, errors);
  optionalInteger(value, "rows", propertyPath(path, "rows"), 1, 32, errors);
  optionalInteger(value, "columns", propertyPath(path, "columns"), 1, 32, errors);
  validateEasing(value.easing, propertyPath(path, "easing"), errors);
}

function validateRegisteredFont(
  fontFamily: string,
  path: string,
  assets: ReadonlyMap<string, AssetInfo>,
  errors: KavioError[]
): void {
  const isKnown = (family: string) => {
    const normalizedFamily = family.toLowerCase();
    return WEB_SAFE_FONT_FAMILIES.has(normalizedFamily)
      || [...assets.values()].some(asset => asset.type === "font" && asset.family?.toLowerCase() === normalizedFamily);
  };
  // Preserve old documents that used a registered literal family containing
  // a comma before CSS stacks were accepted by the schema.
  const families = isKnown(fontFamily) ? [fontFamily] : (() => {
    try { return parseCssFontFamilyStack(fontFamily); }
    catch (error) {
      errors.push(validationError(
        "SCHEMA_INVALID_FIELD", path,
        error instanceof Error ? error.message : "fontFamily is invalid.",
        "Use a comma-separated list of registered family names; quote names containing commas."
      ));
      return [];
    }
  })();
  for (const family of families) {
    if (isKnown(family)) continue;
    errors.push(
      validationError(
        "SCHEMA_FONT_NOT_REGISTERED",
        path,
        `fontFamily "${family}" does not match a registered font asset or known web-safe family.`,
        "Add a font asset with the matching family or use a web-safe family."
      )
    );
  }
}

function requireString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  errors: KavioError[]
): string | undefined {
  if (!(key in record)) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", path, `${key} is required.`));
    return undefined;
  }

  const value = record[key];
  if (typeof value !== "string") {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, `${key} must be a string.`));
    return undefined;
  }

  if (value.length === 0) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, `${key} must not be empty.`));
  }

  return value;
}

function requireInteger(
  record: Record<string, unknown>,
  key: string,
  path: string,
  min: number | undefined,
  max: number | undefined,
  errors: KavioError[]
): number | undefined {
  if (!(key in record)) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", path, `${key} is required.`));
    return undefined;
  }

  return validateIntegerValue(record[key], path, `${key} must be an integer.`, min, max, errors);
}

function requireNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
  min: number | undefined,
  max: number | undefined,
  errors: KavioError[]
): number | undefined {
  if (!(key in record)) {
    errors.push(validationError("SCHEMA_REQUIRED_FIELD", path, `${key} is required.`));
    return undefined;
  }

  return validateNumberValue(record[key], path, `${key} must be a finite number.`, min, max, errors);
}

function optionalString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  errors: KavioError[],
  nullable = false
): string | undefined {
  const value = record[key];
  if (value === undefined || (nullable && value === null)) {
    return undefined;
  }

  if (typeof value !== "string") {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, `${key} must be a string${nullable ? " or null" : ""}.`));
    return undefined;
  }

  return value;
}

function optionalBoolean(record: Record<string, unknown>, key: string, path: string, errors: KavioError[]): boolean | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "boolean") {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, `${key} must be a boolean.`));
    return undefined;
  }

  return value;
}

function optionalInteger(
  record: Record<string, unknown>,
  key: string,
  path: string,
  min: number | undefined,
  max: number | undefined,
  errors: KavioError[],
  nullable = false
): number | undefined {
  const value = record[key];
  if (value === undefined || (nullable && value === null)) {
    return undefined;
  }

  return validateIntegerValue(value, path, `${key} must be an integer${nullable ? " or null" : ""}.`, min, max, errors);
}

function optionalNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
  min: number | undefined,
  max: number | undefined,
  errors: KavioError[]
): number | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }

  return validateNumberValue(value, path, `${key} must be a finite number.`, min, max, errors);
}

function optionalNumberOrString(
  record: Record<string, unknown>,
  key: string,
  path: string,
  min: number | undefined,
  max: number | undefined,
  errors: KavioError[]
): number | string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value === "string" && value.length > 0) {
    return value;
  }

  return validateNumberValue(value, path, `${key} must be a finite number or non-empty string.`, min, max, errors);
}

function optionalCoordinate(record: Record<string, unknown>, key: string, path: string, errors: KavioError[]): void {
  const value = record[key];
  if (value === undefined) {
    return;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return;
  }

  if (typeof value === "string" && (/^-?(?:\d+|\d*\.\d+)%(?:w|h)?$/.test(value) || /{{\s*([^{}]+?)\s*}}/.test(value))) {
    return;
  }

  errors.push(validationError("SCHEMA_INVALID_FIELD", path, `${key} must be a number or percentage string.`));
}

function optionalEnum(
  record: Record<string, unknown>,
  key: string,
  path: string,
  allowed: ReadonlySet<string>,
  errors: KavioError[]
): string | undefined {
  const value = record[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string" || !allowed.has(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, `${key} has an unsupported value.`));
    return undefined;
  }

  return value;
}

function validateIntegerValue(
  value: unknown,
  path: string,
  message: string,
  min: number | undefined,
  max: number | undefined,
  errors: KavioError[]
): number | undefined {
  if (!isInteger(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, message));
    return undefined;
  }

  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, rangeMessage(path, min, max)));
    return undefined;
  }

  return value;
}

function validateNumberValue(
  value: unknown,
  path: string,
  message: string,
  min: number | undefined,
  max: number | undefined,
  errors: KavioError[]
): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, message));
    return undefined;
  }

  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    errors.push(validationError("SCHEMA_INVALID_FIELD", path, rangeMessage(path, min, max)));
    return undefined;
  }

  return value;
}

function rangeMessage(path: string, min: number | undefined, max: number | undefined): string {
  const fieldName = path.slice(path.lastIndexOf(".") + 1);
  if (min !== undefined && max !== undefined) {
    return `${fieldName} must be between ${min} and ${max}.`;
  }
  if (min !== undefined) {
    return `${fieldName} must be greater than or equal to ${min}.`;
  }
  return `${fieldName} must be less than or equal to ${max}.`;
}

function walkStrings(value: unknown, path: string, visit: (value: string, path: string) => void): void {
  if (typeof value === "string") {
    visit(value, path);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      walkStrings(item, indexPath(path, index), visit);
    });
    return;
  }

  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      walkStrings(child, propertyPath(path, key), visit);
    }
  }
}

function validationError(code: string, path: string, message: string, hint?: string): KavioError {
  return kavioError(code, "error", path, message, hint);
}

function validationWarning(code: string, path: string, message: string, hint?: string): KavioError {
  return kavioError(code, "warning", path, message, hint);
}

function kavioError(
  code: string,
  severity: KavioErrorSeverity,
  path: string,
  message: string,
  hint: string | undefined
): KavioError {
  const error: KavioError = {
    code,
    severity,
    message,
    path,
    stage: "validation",
    retryable: false
  };

  if (hint !== undefined) {
    error.hint = hint;
  }

  return error;
}

function propertyPath(parent: string, key: string): string {
  const segment = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : `[${JSON.stringify(key)}]`;
  if (!parent) {
    return segment;
  }

  return segment.startsWith("[") ? `${parent}${segment}` : `${parent}.${segment}`;
}

function indexPath(parent: string, index: number): string {
  return `${parent}[${index}]`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

function isAssetType(value: string): value is AssetType {
  return ASSET_TYPES.has(value as AssetType);
}

function isLayerType(value: string): value is LayerType {
  return LAYER_TYPES.has(value as LayerType);
}

function isPropType(value: string): value is PropType {
  return PROP_TYPES.has(value as PropType);
}

function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === "string" && EXPORT_FORMATS.has(value as ExportFormat);
}

function isAnimatableProperty(value: string): value is AnimatableProperty {
  return ANIMATABLE_PROPERTIES.has(value as AnimatableProperty);
}

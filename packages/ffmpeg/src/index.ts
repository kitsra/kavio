import type {
  CompositionTiming,
  KavioAudioAsset,
  KavioAudioDuck,
  KavioAudioRole,
  KavioAudioTrack,
  KavioExportPreset,
  KavioFit,
  KavioSubjectCropKeyframe,
  KavioVideoAsset,
  KavioVideoCrop,
  KavioVideoLayer
} from "@kitsra/kavio-schema";

export type FfmpegPlanStepKind = "input" | "filter" | "map" | "output" | "argument";

export interface FfmpegPlan {
  steps: FfmpegPlanStep[];
}

interface FfmpegPlanStepBase {
  id: string;
  kind: FfmpegPlanStepKind;
  description: string;
  args: string[];
  notes?: string[];
}

export interface FfmpegInputPlanStep extends FfmpegPlanStepBase {
  kind: "input";
  inputIndex: number;
  source: string;
}

export interface FfmpegFilterPlanStep extends FfmpegPlanStepBase {
  kind: "filter";
  chains: FfmpegFilterChain[];
}

export interface FfmpegMapPlanStep extends FfmpegPlanStepBase {
  kind: "map";
  labels: string[];
}

export interface FfmpegOutputPlanStep extends FfmpegPlanStepBase {
  kind: "output";
  target: string;
}

export interface FfmpegArgumentPlanStep extends FfmpegPlanStepBase {
  kind: "argument";
}

export type FfmpegPlanStep =
  | FfmpegInputPlanStep
  | FfmpegFilterPlanStep
  | FfmpegMapPlanStep
  | FfmpegOutputPlanStep
  | FfmpegArgumentPlanStep;

export interface FfmpegDimensions {
  width: number;
  height: number;
}

export interface FfmpegFilterChain {
  inputLabels: string[];
  filters: string[];
  outputLabel: string;
  expression: string;
}

export interface FfmpegBaseVideoPlanOptions {
  asset: Pick<KavioVideoAsset, "src" | "trimStartFrames" | "trimEndFrames" | "loop">;
  layer: Pick<KavioVideoLayer, "id" | "asset" | "durationFrames" | "fit" | "crop" | "offsetFrames" | "playbackRate" | "reverse">;
  output: FfmpegDimensions | Pick<CompositionTiming, "width" | "height"> | Pick<KavioExportPreset, "width" | "height">;
  fps: number;
  inputIndex?: number;
  inputLabel?: string;
  outputLabel?: string;
  background?: string;
}

export interface FfmpegBaseVideoSequencePlanOptions {
  segments: FfmpegBaseVideoPlanOptions[];
  outputLabel?: string;
}

interface ResolvedBaseVideoLoop {
  /** One source-clock interval retained by FFmpeg's loop filter. */
  segmentFrames: number;
  /** Source-clock frames required before playback-rate conversion. */
  outputFrames: number;
}

interface ResolvedBaseVideoRange {
  trimStartFrames: number;
  durationFrames: number;
  availableInputFrames?: number;
  requestedInputFrames: number;
  /** A finite trimmed interval must be repeated in the filter graph. */
  loop?: ResolvedBaseVideoLoop;
  /** A whole, untrimmed asset can be repeated at input without buffering. */
  streamLoop: boolean;
}

const MAX_LOOP_INTERVAL_BYTES = 128 * 1024 * 1024;

export interface FfmpegInputTrimOptions {
  source: string;
  startFrame?: number;
  durationFrames?: number;
  fps: number;
}

export interface FfmpegFitFilterOptions {
  dimensions: FfmpegDimensions;
  fit?: KavioFit;
  crop?: KavioVideoCrop;
  background?: string;
}

export interface FfmpegOverlayCompositingOptions {
  baseLabel: string;
  overlayLabel: string;
  outputLabel?: string;
  x?: string | number;
  y?: string | number;
  startFrame?: number;
  durationFrames?: number;
  fps?: number;
  shortest?: boolean;
  /** Gate a normalized video plane on exact zero-based presentation frames. */
  frameWindow?: boolean;
}

export interface FfmpegOverlayFrameInputOptions {
  framePattern: string;
  fps: number;
  inputIndex?: number;
  inputLabel?: string;
  outputLabel?: string;
  startNumber?: number;
}

export interface FfmpegOverlayCompositingPlanOptions {
  baseLabel: string;
  frames: FfmpegOverlayFrameInputOptions;
  outputLabel?: string;
  x?: string | number;
  y?: string | number;
  startFrame?: number;
  durationFrames?: number;
  fps?: number;
  shortest?: boolean;
}

export interface FfmpegConcatFilterOptions {
  segmentLabels: string[];
  outputLabel?: string;
  /** Common frame rate of already normalized segments. */
  fps?: number;
}

export interface FfmpegAudioTrackPlanOptions {
  asset: Pick<KavioAudioAsset | KavioVideoAsset, "src" | "trimStartFrames" | "trimEndFrames" | "loop">;
  track: Pick<
    KavioAudioTrack,
    | "id"
    | "asset"
    | "role"
    | "startFrame"
    | "durationFrames"
    | "offsetFrames"
    | "volume"
    | "pan"
    | "volumeEnvelope"
    | "fadeInFrames"
    | "fadeOutFrames"
    | "loop"
    | "duck"
  >;
  inputIndex?: number;
  inputLabel?: string;
  outputLabel?: string;
}

export interface FfmpegAudioMixPlanOptions {
  tracks: FfmpegAudioTrackPlanOptions[];
  mixMode?: "sum" | "normalized";
  fps: number;
  outputLabel?: string;
  normalizeLoudness?: boolean | FfmpegLoudnessNormalizationOptions;
}

export interface FfmpegLoudnessNormalizationOptions {
  integratedLufs?: number;
  truePeakDb?: number;
  loudnessRange?: number;
}

export function createEmptyPlan(): FfmpegPlan {
  return { steps: [] };
}

export function appendPlanStep(plan: FfmpegPlan, step: FfmpegPlanStep): FfmpegPlan {
  return { steps: [...plan.steps, step] };
}

export function renderFfmpegArgs(plan: FfmpegPlan): string[] {
  return plan.steps.flatMap((step) => step.args);
}

export function framesToSeconds(frames: number, fps: number): number {
  assertNonNegativeFrame(frames, "frames");
  assertPositiveFiniteNumber(fps, "fps");
  return frames / fps;
}

export function formatFfmpegTimestamp(seconds: number): string {
  assertFiniteNumber(seconds, "seconds");
  return formatDecimal(seconds);
}

export function buildInputTrimArgs(options: FfmpegInputTrimOptions): string[] {
  assertPositiveFiniteNumber(options.fps, "fps");
  if (options.source.length === 0) {
    throw new Error("FFmpeg input source must not be empty.");
  }

  const args: string[] = [];
  if (options.startFrame !== undefined) {
    assertNonNegativeFrame(options.startFrame, "startFrame");
    if (options.startFrame > 0) {
      args.push("-ss", formatFfmpegTimestamp(framesToSeconds(options.startFrame, options.fps)));
    }
  }
  if (options.durationFrames !== undefined) {
    assertPositiveFrame(options.durationFrames, "durationFrames");
    args.push("-t", formatFfmpegTimestamp(framesToSeconds(options.durationFrames, options.fps)));
  }
  args.push("-i", options.source);
  return args;
}

export function buildFitVideoFilters(options: FfmpegFitFilterOptions): string[] {
  const dimensions = normalizeDimensions(options.dimensions);
  const fit = options.fit ?? "cover";
  const background = escapeFilterValue(options.background ?? "black");
  const width = String(dimensions.width);
  const height = String(dimensions.height);

  switch (fit) {
    case "cover":
      return [
        `scale=${width}:${height}:force_original_aspect_ratio=increase`,
        buildCoverCropFilter(width, height, options.crop),
        "setsar=1"
      ];
    case "contain":
      return [
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        ...(options.background === "transparent" ? ["format=rgba"] : []),
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${options.background === "transparent" ? "black@0" : background}`,
        "setsar=1"
      ];
    case "fill":
      return [`scale=${width}:${height}`, "setsar=1"];
    case "none":
      // Crop before padding so a wide, short source can use both operations.
      // RGBA allows placement on odd pixels and keeps inset padding transparent.
      return [
        "format=rgba",
        `crop='min(iw,${width})':'min(ih,${height})':floor((iw-ow)/2):floor((ih-oh)/2)`,
        `pad=${width}:${height}:floor((ow-iw)/2):floor((oh-ih)/2):color=${options.background === "transparent" ? "black@0" : background}`,
        "setsar=1"
      ];
    default:
      throw new Error(`Unsupported video fit "${fit}".`);
  }
}

export function buildBaseVideoFilterChain(options: FfmpegBaseVideoPlanOptions): FfmpegFilterChain {
  assertPositiveFiniteNumber(options.fps, "fps");
  assertPositiveFrame(options.layer.durationFrames, "layer.durationFrames");
  const inputIndex = options.inputIndex ?? 0;
  const inputLabel = options.inputLabel ?? streamLabel(inputIndex, "v");
  const outputLabel = options.outputLabel ?? `${sanitizeLabelPart(options.layer.id)}_base`;
  const playbackRate = options.layer.playbackRate ?? 1;
  assertNonNegativeFiniteNumber(playbackRate, "layer.playbackRate");

  const fitOptions: FfmpegFitFilterOptions = {
    dimensions: normalizeDimensions(options.output)
  };
  if (options.layer.fit !== undefined) {
    fitOptions.fit = options.layer.fit;
  }
  if (options.layer.crop !== undefined) {
    fitOptions.crop = options.layer.crop;
  }
  if (options.background !== undefined) {
    fitOptions.background = options.background;
  }

  const range = baseVideoRange(options);
  const { trimStartFrames, durationFrames } = range;
  // Crop before buffering reversed frames to keep memory bounded by the output
  // dimensions. Mirror the keyframe times so the crop follows the output clock.
  const crop = fitOptions.crop;
  if (range.loop !== undefined && crop?.mode === "subject" && crop.keyframes?.length) {
    throw new Error("Looped video with animated subject crop is unsupported because crop keys follow the program clock.");
  }
  if (options.layer.reverse && playbackRate !== 0 && crop?.mode === "subject" && crop.keyframes?.length) {
    const last = options.layer.durationFrames - 1;
    fitOptions.crop = { ...crop, keyframes: crop.keyframes.map(key => ({ ...key, frame: last - key.frame })).reverse() };
  }
  // A cut can start between two source frames, even after the last frame's
  // timestamp. A seek rebases timestamps around zero. Keep the preceding
  // picture until fps selects the picture for output frame zero.
  const outputFps = `fps=${formatDecimal(options.fps)}:start_time=0:round=up:eof_action=pass`;
  const exactFiniteLoopRange = options.asset.loop === true && range.availableInputFrames !== undefined;
  const filters = range.loop === undefined
    ? exactFiniteLoopRange
      ? buildFiniteVideoFilters(options, fitOptions, range, outputFps)
      : [
      ...(trimStartFrames > 0 ? [`trim=end=${formatFfmpegTimestamp(framesToSeconds(durationFrames, options.fps))}`] : []),
      `setpts=${playbackRate === 0 || playbackRate === 1
        ? (trimStartFrames > 0 ? "PTS" : "PTS-STARTPTS")
        : `(${trimStartFrames > 0 ? "PTS" : "PTS-STARTPTS"})/${formatDecimal(playbackRate)}`}`,
      // A picture becomes eligible at the first output tick on or after its PTS.
      // Nearest rounding can display a future source frame before it starts.
      outputFps,
      ...(playbackRate === 0 ? ["trim=end_frame=1"] : []),
      // Seeking and source time-base rounding can leave a clip a frame short or long.
      // Normalize each segment before concat so the next cut stays on its frame.
      `tpad=stop_mode=clone:stop=${options.layer.durationFrames}`,
      `trim=end_frame=${options.layer.durationFrames}`,
      ...buildFitVideoFilters(fitOptions),
      ...(options.layer.reverse && playbackRate !== 0 ? [options.background === "transparent" ? "format=rgba" : "format=yuv420p", "reverse", "setpts=PTS-STARTPTS"] : [])
      ]
    : buildLoopedVideoFilters(options, fitOptions, range.loop, range.trimStartFrames, outputFps);

  return createFilterChain([inputLabel], filters, outputLabel);
}

function buildFiniteVideoFilters(
  options: FfmpegBaseVideoPlanOptions,
  fitOptions: FfmpegFitFilterOptions,
  range: ResolvedBaseVideoRange,
  outputFps: string
): string[] {
  const playbackRate = options.layer.playbackRate ?? 1;
  const end = range.trimStartFrames + Math.min(range.availableInputFrames!, range.requestedInputFrames);
  const reverse = options.layer.reverse && playbackRate !== 0
    ? [options.background === "transparent" ? "format=rgba" : "format=yuv420p", "reverse", "setpts=PTS-STARTPTS"]
    : [];
  const origin = [
    // A keyframe seek can expose a preroll picture. Normalize from source
    // origin and select source frame numbers before any rate conversion.
    outputFps,
    `trim=start_frame=${range.trimStartFrames}:end_frame=${end}`,
    "setpts=N"
  ];
  if (playbackRate === 0) {
    return [
      ...origin,
      "trim=end_frame=1",
      `tpad=stop_mode=clone:stop=${options.layer.durationFrames}`,
      `trim=end_frame=${options.layer.durationFrames}`,
      ...buildFitVideoFilters(fitOptions)
    ];
  }
  return [
    ...origin,
    "settb=expr=intb/10000",
    `setpts=floor(N*10000/${formatDecimal(playbackRate)})`,
    outputFps,
    `tpad=stop_mode=clone:stop=${options.layer.durationFrames}`,
    `trim=end_frame=${options.layer.durationFrames}`,
    ...buildFitVideoFilters(fitOptions),
    ...reverse
  ];
}

function buildLoopedVideoFilters(
  options: FfmpegBaseVideoPlanOptions,
  fitOptions: FfmpegFitFilterOptions,
  loop: ResolvedBaseVideoLoop,
  trimStartFrames: number,
  outputFps: string
): string[] {
  const dimensions = normalizeDimensions(options.output);
  const estimatedBytes = loop.segmentFrames * dimensions.width * dimensions.height * 4;
  if (!Number.isSafeInteger(estimatedBytes) || estimatedBytes > MAX_LOOP_INTERVAL_BYTES) {
    throw new RangeError("Video loop interval exceeds the 128 MiB bounded-memory limit. Shorten trimEndFrames or reduce dimensions.");
  }
  const playbackRate = options.layer.playbackRate ?? 1;
  return [
    // Decode from the source origin, then select an exact normalized source
    // frame interval. Seeking before normalization can retain a keyframe
    // preroll picture and shift loop frame zero.
    outputFps,
    `trim=start_frame=${trimStartFrames}:end_frame=${trimStartFrames + loop.segmentFrames}`,
    "setpts=N",
    ...buildFitVideoFilters(fitOptions),
    `loop=loop=-1:size=${loop.segmentFrames}:start=0`,
    `trim=end_frame=${loop.outputFrames}`,
    // Keep source samples on exact integer output ticks. AVTB alone rounds
    // repeating VFR intervals and can make a later source sample eligible one
    // output frame too late.
    "settb=expr=intb/10000",
    `setpts=floor(N*10000/${formatDecimal(playbackRate)})`,
    outputFps,
    `tpad=stop_mode=clone:stop=${options.layer.durationFrames}`,
    `trim=end_frame=${options.layer.durationFrames}`,
    ...(options.layer.reverse && playbackRate !== 0
      ? [options.background === "transparent" ? "format=rgba" : "format=yuv420p", "reverse", "setpts=PTS-STARTPTS"]
      : [])
  ];
}

function buildCoverCropFilter(width: string, height: string, crop: KavioVideoCrop | undefined): string {
  if (crop?.mode !== "subject") {
    return `crop=${width}:${height}`;
  }

  const x = escapeFilterExpression(buildSubjectCropExpression(crop, "x"));
  const y = escapeFilterExpression(buildSubjectCropExpression(crop, "y"));
  if (x.length + y.length > 80000) throw new RangeError("Subject crop expression exceeds the FFmpeg command budget. Reduce the number of tracking keys.");
  return `crop=${width}:${height}:${x}:${y}`;
}

function buildSubjectCropExpression(crop: Extract<KavioVideoCrop, { mode: "subject" }>, axis: "x" | "y"): string {
  const focus = buildSubjectFocusExpression(crop, axis);
  const dimensionExpression = axis === "x" ? "iw-ow" : "ih-oh";
  return `min(max((${dimensionExpression})*(${focus}),0),${dimensionExpression})`;
}

function buildSubjectFocusExpression(crop: Extract<KavioVideoCrop, { mode: "subject" }>, axis: "x" | "y"): string {
  const points: KavioSubjectCropKeyframe[] = [];
  const staticValue = crop[axis];
  const keyframes = crop.keyframes ?? [];

  if (keyframes.length === 0 && typeof staticValue === "number") {
    assertNormalizedUnit(staticValue, `crop.${axis}`);
    points.push({ frame: 0, x: crop.x ?? 0.5, y: crop.y ?? 0.5 });
  }

  for (const keyframe of keyframes) {
    assertNonNegativeFrame(keyframe.frame, "crop.keyframes.frame");
    assertNormalizedUnit(keyframe.x, "crop.keyframes.x");
    assertNormalizedUnit(keyframe.y, "crop.keyframes.y");
    points.push({ ...keyframe });
  }

  if (points.length === 0) {
    return "0.5";
  }

  const sorted = [...points].sort((a, b) => a.frame - b.frame);
  if (sorted.length === 1) {
    return formatDecimal(sorted[0]![axis]);
  }

  // Keep the expression parser stack logarithmic for tracked subjects.
  // Interval i ends at key i. The two outside intervals hold the endpoints.
  function interval(lo: number, hi: number): string {
    if (lo === hi) {
      if (lo === 0) return formatDecimal(sorted[0]![axis]);
      const current = sorted[lo-1]!;
      const next = sorted[lo];
      const from = formatDecimal(current[axis]);
      if (!next || next.frame === current.frame || current[axis] === next[axis]) return from;
      const to = formatDecimal(next[axis]);
      if (next.frame === current.frame + 1) return to;
      return `${from}+(${to}-${from})*(n-${current.frame})/${next.frame-current.frame}`;
    }
    const mid = Math.floor((lo+hi)/2);
    return `if(lte(n,${sorted[mid]!.frame}),${interval(lo,mid)},${interval(mid+1,hi)})`;
  }
  if (sorted.every(key=>key[axis] === sorted[0]![axis])) return formatDecimal(sorted[0]![axis]);
  return interval(0,sorted.length);
}

export function planBaseVideo(options: FfmpegBaseVideoPlanOptions): FfmpegPlan {
  const inputIndex = options.inputIndex ?? 0;
  const inputStep = buildBaseVideoInputStep(options, inputIndex);
  const filterChain = buildBaseVideoFilterChain(options);

  const steps: FfmpegPlanStep[] = [
    inputStep,
    createFilterStep({
      id: `${sanitizeLabelPart(options.layer.id)}:base-filter`,
      description: `Normalize base video layer "${options.layer.id}" to ${options.output.width}x${options.output.height}.`,
      chains: [filterChain]
    })
  ];

  return { steps };
}

export interface FfmpegVideoPipOverlayPlanOptions {
  /** Pip source, trimmed/normalized to the pip plane's dimensions via `output`. */
  segment: FfmpegBaseVideoPlanOptions;
  /** Video stream label the pip plane composites onto. */
  baseLabel: string;
  x?: string | number;
  y?: string | number;
  /** Composition frame window during which the pip plane is visible. */
  startFrame?: number;
  durationFrames?: number;
  fps: number;
  outputLabel: string;
}

/**
 * Composite one video layer over another video stream (picture-in-picture):
 * declare the pip input, normalize it to the pip plane's dimensions, and
 * overlay it at a fixed position bounded to its frame window. Simultaneous
 * video layers stack by chaining plans, each consuming the previous output
 * label; the browser graphics overlay still composites on top of them all.
 */
export function planVideoPipOverlay(options: FfmpegVideoPipOverlayPlanOptions): FfmpegPlan {
  const inputIndex = options.segment.inputIndex ?? 1;
  const pipLabel = options.segment.outputLabel ?? `${sanitizeLabelPart(options.segment.layer.id)}_pip`;
  const segment = withBaseVideoLabels(options.segment, inputIndex, pipLabel);

  const compositeOptions: FfmpegOverlayCompositingOptions = {
    baseLabel: options.baseLabel,
    overlayLabel: pipLabel,
    frameWindow: true,
    outputLabel: options.outputLabel,
    fps: options.fps,
    ...(options.x !== undefined && { x: options.x }),
    ...(options.y !== undefined && { y: options.y }),
    ...(options.startFrame !== undefined && { startFrame: options.startFrame }),
    ...(options.durationFrames !== undefined && { durationFrames: options.durationFrames })
  };

  const source = buildBaseVideoFilterChain(segment);
  // Enabling overlay alone lets framesync consume a delayed clip before its
  // first visible frame. Place the normalized samples on the composition clock.
  const timed = options.startFrame ? createFilterChain(source.inputLabels,
    [...source.filters, "settb=expr=1/" + formatDecimal(options.fps), "setpts=N+" + options.startFrame], pipLabel) : source;
  return {
    steps: [
      buildBaseVideoInputStep(segment, inputIndex),
      createFilterStep({
        id: `${sanitizeLabelPart(options.segment.layer.id)}:pip-composite`,
        description: `Composite video layer "${options.segment.layer.id}" as a picture-in-picture plane over "${options.baseLabel}".`,
        chains: [timed, buildOverlayCompositingFilterChain(compositeOptions)]
      })
    ]
  };
}

export function planBaseVideoSequence(options: FfmpegBaseVideoSequencePlanOptions): FfmpegPlan {
  if (options.segments.length === 0) {
    throw new Error("At least one base video segment is required.");
  }

  const inputSteps: FfmpegInputPlanStep[] = [];
  const chains: FfmpegFilterChain[] = [];
  const segmentLabels: string[] = [];

  options.segments.forEach((segment, index) => {
    const inputIndex = segment.inputIndex ?? index;
    const fallbackLabel = `${sanitizeLabelPart(segment.layer.id)}_base`;
    const segmentLabel =
      options.segments.length === 1 ? (options.outputLabel ?? segment.outputLabel ?? fallbackLabel) : (segment.outputLabel ?? `base_segment_${index}`);
    const plannedSegment = withBaseVideoLabels(segment, inputIndex, segmentLabel);

    inputSteps.push(buildBaseVideoInputStep(plannedSegment, inputIndex));
    chains.push(buildBaseVideoFilterChain(plannedSegment));
    segmentLabels.push(segmentLabel);
  });

  if (options.segments.length > 1) {
    const fps = options.segments[0]!.fps;
    chains.push(buildConcatFilterChain({
      segmentLabels,
      outputLabel: options.outputLabel ?? "base_concat",
      ...(options.segments.every(segment => segment.fps === fps) ? { fps } : {})
    }));
  }

  return {
    steps: [
      ...inputSteps,
      createFilterStep({
        id: "base-video:filter",
        description:
          options.segments.length === 1
            ? "Normalize one base video segment."
            : `Normalize and concatenate ${options.segments.length} base video segments.`,
        chains
      })
    ]
  };
}

export function buildOverlayCompositingFilterChain(options: FfmpegOverlayCompositingOptions): FfmpegFilterChain {
  const outputLabel = options.outputLabel ?? "composited";
  const x = formatOverlayCoordinate(options.x ?? 0);
  const y = formatOverlayCoordinate(options.y ?? 0);
  const overlayOptions = [`x=${x}`, `y=${y}`, "format=auto"];

  if (options.shortest !== undefined) {
    overlayOptions.push(`shortest=${options.shortest ? "1" : "0"}`);
  }

  const enableExpression = buildOverlayEnableExpression(options);
  if (enableExpression !== undefined) {
    overlayOptions.push(`enable='${enableExpression}'`);
  }

  return createFilterChain([options.baseLabel, options.overlayLabel], [`overlay=${overlayOptions.join(":")}`], outputLabel);
}

export function buildOverlayCompositingArgs(options: FfmpegOverlayCompositingOptions): string[] {
  return buildFilterComplexArgs([buildOverlayCompositingFilterChain(options)]);
}

export function buildOverlayFrameInputArgs(options: FfmpegOverlayFrameInputOptions): string[] {
  assertPositiveFiniteNumber(options.fps, "fps");
  if (options.framePattern.length === 0) {
    throw new Error("Overlay frame pattern must not be empty.");
  }

  const args = ["-framerate", formatDecimal(options.fps)];
  if (options.startNumber !== undefined) {
    assertNonNegativeFrame(options.startNumber, "startNumber");
    args.push("-start_number", String(options.startNumber));
  }
  args.push("-i", options.framePattern);
  return args;
}

export function buildOverlayFrameFilterChain(options: FfmpegOverlayFrameInputOptions): FfmpegFilterChain {
  const inputIndex = options.inputIndex ?? 1;
  const inputLabel = options.inputLabel ?? streamLabel(inputIndex, "v");
  const outputLabel = options.outputLabel ?? "overlay_frames";
  return createFilterChain([inputLabel], ["format=rgba", "setpts=PTS-STARTPTS"], outputLabel);
}

export function planOverlayCompositing(options: FfmpegOverlayCompositingPlanOptions): FfmpegPlan {
  const inputIndex = options.frames.inputIndex ?? 1;
  const overlayLabel = options.frames.outputLabel ?? "overlay_frames";
  const frames = withOverlayFrameLabels(options.frames, inputIndex, overlayLabel);
  const compositeOptions = buildOverlayCompositingPlanFilterOptions(options, overlayLabel);

  return {
    steps: [
      createInputStep({
        id: "overlay-frames:input",
        description: `Read transparent overlay frame sequence "${options.frames.framePattern}".`,
        args: buildOverlayFrameInputArgs(frames),
        inputIndex,
        source: options.frames.framePattern
      }),
      createFilterStep({
        id: "overlay-frames:composite",
        description: "Prepare transparent overlay frames and composite them over the base video.",
        chains: [buildOverlayFrameFilterChain(frames), buildOverlayCompositingFilterChain(compositeOptions)]
      })
    ]
  };
}

export function buildConcatFilterChain(options: FfmpegConcatFilterOptions): FfmpegFilterChain {
  if (options.segmentLabels.length === 0) {
    throw new Error("At least one segment label is required for concat planning.");
  }

  const filters = [`concat=n=${options.segmentLabels.length}:v=1:a=0`];
  if (options.fps !== undefined) {
    assertPositiveFiniteNumber(options.fps, "fps");
    // concat cannot infer a duration from a single frame's timestamp.
    // Assign one tick per frame so consecutive one-frame cuts stay distinct.
    filters.push(`settb=expr=1/${formatDecimal(options.fps)}`, "setpts=N");
  }
  return createFilterChain(options.segmentLabels, filters, options.outputLabel ?? "base_concat");
}

export function buildAudioMixFilterChains(options: FfmpegAudioMixPlanOptions): FfmpegFilterChain[] {
  return buildAudioMixPlanParts(options).chains;
}

export function planAudioMix(options: FfmpegAudioMixPlanOptions): FfmpegPlan {
  const parts = buildAudioMixPlanParts(options);
  return {
    steps: [
      ...parts.inputSteps,
      createFilterStep({
        id: "audio-mix:filter",
        description: `Mix ${options.tracks.length} audio track${options.tracks.length === 1 ? "" : "s"}.`,
        chains: parts.chains,
        notes: parts.notes
      })
    ]
  };
}

export function buildFilterComplexArgs(chains: FfmpegFilterChain[]): string[] {
  if (chains.length === 0) {
    return [];
  }

  return ["-filter_complex", chains.map((chain) => chain.expression).join(";")];
}

export function createInputStep(options: {
  id: string;
  description: string;
  args: string[];
  inputIndex: number;
  source: string;
  notes?: string[];
}): FfmpegInputPlanStep {
  return withOptionalNotes(
    {
      id: options.id,
      kind: "input",
      description: options.description,
      args: [...options.args],
      inputIndex: options.inputIndex,
      source: options.source
    },
    options.notes
  );
}

export function createFilterStep(options: {
  id: string;
  description: string;
  chains: FfmpegFilterChain[];
  notes?: string[];
}): FfmpegFilterPlanStep {
  return withOptionalNotes(
    {
      id: options.id,
      kind: "filter",
      description: options.description,
      chains: options.chains.map(cloneFilterChain),
      args: buildFilterComplexArgs(options.chains)
    },
    options.notes
  );
}

export function createMapStep(options: { id: string; description: string; labels: string[]; notes?: string[] }): FfmpegMapPlanStep {
  return withOptionalNotes(
    {
      id: options.id,
      kind: "map",
      description: options.description,
      labels: [...options.labels],
      args: options.labels.flatMap((label) => ["-map", bracketLabel(label)])
    },
    options.notes
  );
}

export function createOutputStep(options: {
  id: string;
  description: string;
  target: string;
  args?: string[];
  notes?: string[];
}): FfmpegOutputPlanStep {
  return withOptionalNotes(
    {
      id: options.id,
      kind: "output",
      description: options.description,
      target: options.target,
      args: [...(options.args ?? []), options.target]
    },
    options.notes
  );
}

export function createArgumentStep(options: {
  id: string;
  description: string;
  args: string[];
  notes?: string[];
}): FfmpegArgumentPlanStep {
  return withOptionalNotes(
    {
      id: options.id,
      kind: "argument",
      description: options.description,
      args: [...options.args]
    },
    options.notes
  );
}

interface AudioMixPlanParts {
  inputSteps: FfmpegInputPlanStep[];
  chains: FfmpegFilterChain[];
  notes: string[];
}

interface ResolvedAudioTrackPlan {
  option: FfmpegAudioTrackPlanOptions;
  inputIndex: number;
  inputLabel: string;
  outputLabel: string;
  sourceStartFrame: number;
  durationFrames?: number;
  loop?: { segmentFrames: number; outputFrames: number };
  streamLoop: boolean;
  notes: string[];
}

function withBaseVideoLabels(options: FfmpegBaseVideoPlanOptions, inputIndex: number, outputLabel: string): FfmpegBaseVideoPlanOptions {
  return {
    ...options,
    inputIndex,
    outputLabel
  };
}

function baseVideoRange(options: FfmpegBaseVideoPlanOptions): ResolvedBaseVideoRange {
  const assetStart = options.asset.trimStartFrames ?? 0;
  const offset = options.layer.offsetFrames ?? 0;
  assertNonNegativeFrame(assetStart, "asset.trimStartFrames");
  assertNonNegativeFrame(offset, "layer.offsetFrames");
  const trimStartFrames = assetStart + offset;
  const playbackRate = options.layer.playbackRate ?? 1;
  assertNonNegativeFiniteNumber(playbackRate, "layer.playbackRate");
  // The final source index is floor((duration - 1) * rate), not
  // ceil(duration * rate) - 1. This keeps fractional rates from allocating a
  // loop cache when all requested samples already fit inside the interval.
  const requestedInputFrames = playbackRate === 0
    ? 1
    : Math.floor((options.layer.durationFrames - 1) * playbackRate) + 1;
  const hasTrimEnd = options.asset.trimEndFrames !== null && options.asset.trimEndFrames !== undefined;
  const availableInputFrames =
    !hasTrimEnd
      ? undefined
      : Math.max(0, options.asset.trimEndFrames! - trimStartFrames);
  if (hasTrimEnd && availableInputFrames! < 1) {
    throw new RangeError("asset.trimEndFrames must be greater than trimStartFrames plus layer.offsetFrames.");
  }
  const loopRequested = options.asset.loop === true && playbackRate !== 0;
  const loop = loopRequested && availableInputFrames !== undefined && requestedInputFrames > availableInputFrames
    ? { segmentFrames: availableInputFrames!, outputFrames: requestedInputFrames }
    : undefined;
  const streamLoop = loopRequested && availableInputFrames === undefined && requestedInputFrames > 1;
  if (streamLoop && trimStartFrames > 0) {
    throw new Error("Whole-file video looping with trimStartFrames or layer.offsetFrames requires trimEndFrames to define the repeat interval.");
  }
  const durationFrames = availableInputFrames === undefined || loopRequested
    ? requestedInputFrames
    : Math.min(requestedInputFrames, availableInputFrames);
  assertPositiveFrame(durationFrames, "durationFrames");
  return {
    trimStartFrames,
    durationFrames,
    ...(availableInputFrames === undefined ? {} : { availableInputFrames }),
    requestedInputFrames,
    ...(loop === undefined ? {} : { loop }),
    streamLoop
  };
}

function buildBaseVideoInputStep(options: FfmpegBaseVideoPlanOptions, inputIndex: number): FfmpegInputPlanStep {
  const range = baseVideoRange(options);
  const { trimStartFrames, durationFrames, availableInputFrames, requestedInputFrames } = range;
  const notes: string[] = [];

  if (availableInputFrames !== undefined && availableInputFrames < requestedInputFrames && !options.asset.loop) {
    notes.push("asset trimEndFrames is shorter than the requested layer duration at the configured playback rate");
  }
  if (range.loop !== undefined) {
    notes.push(`repeat the explicit ${range.loop.segmentFrames}-frame trimmed interval before playback-rate conversion`);
  } else if (range.streamLoop) {
    notes.push("repeat the whole untrimmed source with FFmpeg input stream looping before playback-rate conversion");
  }

  return createInputStep({
    id: `${sanitizeLabelPart(options.layer.id)}:input`,
    description: `Read video asset "${options.layer.asset}" for layer "${options.layer.id}".`,
    // With keyframe preroll, an input -t can expire before the requested
    // start. Bound that segment in the timestamp-aware filter instead.
    args: [
      ...(range.streamLoop ? ["-stream_loop", "-1"] : []),
      ...(trimStartFrames > 0 && !(options.asset.loop === true && range.availableInputFrames !== undefined) ? ["-noaccurate_seek"] : []),
      ...buildInputTrimArgs({
        source: options.asset.src,
        // A finite loop is frame-trimmed after normalized source fps so a
        // keyframe seek cannot introduce a preceding picture into iteration 0.
        ...(options.asset.loop === true && range.availableInputFrames !== undefined ? {} : { startFrame: trimStartFrames }),
        ...(trimStartFrames === 0 && !(options.asset.loop === true && range.availableInputFrames !== undefined) ? { durationFrames } : {}),
        fps: options.fps
      })
    ],
    inputIndex,
    source: options.asset.src,
    notes
  });
}

function withOverlayFrameLabels(
  options: FfmpegOverlayFrameInputOptions,
  inputIndex: number,
  outputLabel: string
): FfmpegOverlayFrameInputOptions {
  return {
    ...options,
    inputIndex,
    outputLabel
  };
}

function buildOverlayCompositingPlanFilterOptions(
  options: FfmpegOverlayCompositingPlanOptions,
  overlayLabel: string
): FfmpegOverlayCompositingOptions {
  const compositeOptions: FfmpegOverlayCompositingOptions = {
    baseLabel: options.baseLabel,
    overlayLabel,
    outputLabel: options.outputLabel ?? "video_composited"
  };
  if (options.x !== undefined) {
    compositeOptions.x = options.x;
  }
  if (options.y !== undefined) {
    compositeOptions.y = options.y;
  }
  if (options.startFrame !== undefined) {
    compositeOptions.startFrame = options.startFrame;
  }
  if (options.durationFrames !== undefined) {
    compositeOptions.durationFrames = options.durationFrames;
  }
  if (options.fps !== undefined) {
    compositeOptions.fps = options.fps;
  }
  if (options.shortest !== undefined) {
    compositeOptions.shortest = options.shortest;
  }
  return compositeOptions;
}

function buildAudioMixPlanParts(options: FfmpegAudioMixPlanOptions): AudioMixPlanParts {
  if (options.mixMode !== undefined && options.mixMode !== "normalized" && options.mixMode !== "sum") {
    throw new Error("Audio mixMode must be normalized or sum.");
  }
  assertPositiveFiniteNumber(options.fps, "fps");
  if (options.tracks.length === 0) {
    throw new Error("At least one audio track is required for mix planning.");
  }

  const ids = new Set(options.tracks.map(({track}) => track.id));
  if (ids.size !== options.tracks.length) throw new Error("Audio track IDs must be unique.");
  const automationKeys = options.tracks.reduce((n, {track}) => n + (track.volumeEnvelope?.length ?? 0), 0);
  if (automationKeys > 512) throw new Error("Audio volume automation exceeds 512 keys per mix.");

  const resolvedTracks = options.tracks.map((track, index) => resolveAudioTrackPlan(track, index));
  if (new Set(resolvedTracks.map(track => track.outputLabel)).size !== resolvedTracks.length)
    throw new Error("Audio track names produce duplicate filter labels. Choose distinct alphanumeric IDs.");
  const chains: FfmpegFilterChain[] = [];
  const notes: string[] = [];
  const inputSteps = resolvedTracks.map((resolved) => {
    notes.push(...resolved.notes.map((note) => `${resolved.option.track.id}: ${note}`));
    const trimOptions: FfmpegInputTrimOptions = {
      source: resolved.option.asset.src,
      startFrame: resolved.sourceStartFrame,
      fps: options.fps
    };
    if (resolved.loop !== undefined) {
      trimOptions.durationFrames = resolved.loop.segmentFrames;
    } else if (resolved.durationFrames !== undefined) {
      trimOptions.durationFrames = resolved.durationFrames;
    }
    const args = buildInputTrimArgs(trimOptions);
    if (resolved.streamLoop) {
      args.unshift("-stream_loop", "-1");
    }
    return createInputStep({
      id: `${sanitizeLabelPart(resolved.option.track.id)}:audio-input`,
      description: `Read ${resolved.option.track.role} audio asset "${resolved.option.track.asset}" for track "${resolved.option.track.id}".`,
      args,
      inputIndex: resolved.inputIndex,
      source: resolved.option.asset.src,
      notes: resolved.notes
    });
  });

  const mixLabels = new Map<string, string>();
  for (const resolved of resolvedTracks) {
    mixLabels.set(resolved.option.track.id, resolved.outputLabel);
  }

  const duckingPlans = resolvedTracks.flatMap((resolved) => {
    const duck = resolved.option.track.duck;
    if (duck === undefined) {
      return [];
    }
    return [{ resolved, duck, sidechains: findAudioTracksByRole(resolvedTracks, duck.against, resolved.option.track.id) }];
  });
  const sidechainUses = new Map<string, number>();
  for (const plan of duckingPlans) {
    for (const {option:{track}} of plan.sidechains)
      sidechainUses.set(track.id, (sidechainUses.get(track.id) ?? 0) + 1);
  }

  for (const resolved of resolvedTracks) {
    chains.push(buildAudioTrackFilterChain(resolved, options, resolved.outputLabel));
    const uses = sidechainUses.get(resolved.option.track.id) ?? 0;
    if (uses > 0) {
      const labels = [
        `${resolved.outputLabel}_mix`,
        ...Array.from({ length: uses }, (_, index) => `${resolved.outputLabel}_sidechain_${index}`)
      ];
      chains.push(buildAudioSplitFilterChain(resolved.outputLabel, labels));
      mixLabels.set(resolved.option.track.id, labels[0]!);
    }
  }

  const sidechainIndexes = new Map<string, number>();
  for (const { resolved, duck, sidechains } of duckingPlans) {
    const labels = sidechains.map(sidechain => {
      const id = sidechain.option.track.id;
      const index = sidechainIndexes.get(id) ?? 0;
      sidechainIndexes.set(id,index+1);
      const label = `${sidechain.outputLabel}_sidechain_${index}`;
      // Keep every detector input alive until the main track ends. Padding
      // only after amix can lose the tail when the last voice reaches EOF.
      const padded = `${label}_padded`;
      chains.push(createFilterChain([label], ["apad"], padded));
      return padded;
    });
    const sidechainLabel = labels.length === 1 ? labels[0]! : `${resolved.outputLabel}_detector`;
    if (labels.length > 1) {
      // Preserve the original detector level when only one speaker is active.
      chains.push(createFilterChain(labels,[`amix=inputs=${labels.length}:duration=longest:normalize=0`],sidechainLabel));
    }
    const duckedLabel = `${sanitizeLabelPart(resolved.option.track.id)}_ducked`;
    // FFmpeg can stop sidechaincompress at main-input EOF while it still
    // has buffered samples waiting for slower detector packets. Pad both
    // inputs, then use an inaudible copy of the real track as the clock.
    // This also respects short sources and tracks with no declared end.
    const main = mixLabels.get(resolved.option.track.id) ?? resolved.outputLabel;
    const clock = `${duckedLabel}_clock`;
    const signal = `${duckedLabel}_signal`;
    const padded = `${duckedLabel}_padded`;
    const compressed = `${duckedLabel}_compressed`;
    chains.push(
      buildAudioSplitFilterChain(main, [clock, signal]),
      createFilterChain([signal], ["apad"], padded),
      createFilterChain([padded, sidechainLabel], [buildAudioDuckingFilter(duck, options.fps)], compressed),
      createFilterChain([clock, compressed], ["amix=inputs=2:duration=first:weights='0 1':normalize=0"], duckedLabel)
    );
    mixLabels.set(resolved.option.track.id, duckedLabel);
    notes.push(`${resolved.option.track.id}: sidechain compression emitted against ${duck.against}`);
  }

  const finalTrackLabels = resolvedTracks.map((resolved) => mixLabels.get(resolved.option.track.id) ?? resolved.outputLabel);
  const mixFilters = [`amix=inputs=${finalTrackLabels.length}:duration=longest:dropout_transition=0${options.mixMode === "sum" ? ":normalize=0" : ""}`];
  if (options.normalizeLoudness !== false && (options.mixMode !== "sum" || options.normalizeLoudness !== undefined)) {
    mixFilters.push(buildLoudnessNormalizationFilter(options.normalizeLoudness));
  }
  chains.push(createFilterChain(finalTrackLabels, mixFilters, options.outputLabel ?? "audio_mix"));

  return { inputSteps, chains, notes };
}

function resolveAudioTrackPlan(option: FfmpegAudioTrackPlanOptions, index: number): ResolvedAudioTrackPlan {
  assertNonNegativeFrame(option.track.startFrame, "track.startFrame");
  const inputIndex = option.inputIndex ?? index;
  const inputLabel = option.inputLabel ?? streamLabel(inputIndex, "a");
  const outputLabel = option.outputLabel ?? `${sanitizeLabelPart(option.track.id)}_audio`;
  const assetTrimStartFrames = option.asset.trimStartFrames ?? 0;
  const offsetFrames = option.track.offsetFrames ?? 0;
  assertNonNegativeFrame(assetTrimStartFrames, "asset.trimStartFrames");
  assertNonNegativeFrame(offsetFrames, "track.offsetFrames");
  const sourceStartFrame = assetTrimStartFrames + offsetFrames;
  assertNonNegativeFrame(sourceStartFrame, "audio source start frame");
  const notes: string[] = [];

  const trimEndFrames = option.asset.trimEndFrames === null ? undefined : option.asset.trimEndFrames;
  const loopRequested = option.track.loop === true || option.asset.loop === true;
  let durationFrames = option.track.durationFrames;
  let availableFrames: number | undefined;
  if (durationFrames !== undefined) {
    assertPositiveFrame(durationFrames, "track.durationFrames");
  }
  if (trimEndFrames !== undefined) {
    assertNonNegativeFrame(trimEndFrames, "asset.trimEndFrames");
    availableFrames = Math.max(0, trimEndFrames - sourceStartFrame);
    if (durationFrames === undefined) {
      durationFrames = availableFrames;
    } else if (!option.track.loop && !option.asset.loop) {
      durationFrames = Math.min(durationFrames, availableFrames);
    }
  }

  let loop: ResolvedAudioTrackPlan["loop"];
  let streamLoop = false;
  if (loopRequested && durationFrames === undefined) {
    notes.push("loop expansion not emitted because durationFrames and trimEndFrames do not define a finite output duration");
  } else if (loopRequested && availableFrames !== undefined && durationFrames !== undefined && durationFrames > availableFrames) {
    if (availableFrames > 0) {
      loop = { segmentFrames: availableFrames, outputFrames: durationFrames };
    } else {
      notes.push("loop expansion not emitted because the trimmed source range is empty");
    }
  } else if (loopRequested && trimEndFrames === undefined && durationFrames !== undefined) {
    if (sourceStartFrame === 0) {
      streamLoop = true;
    } else {
      notes.push("loop expansion not emitted because a source offset without trimEndFrames does not define the repeat boundary");
    }
  }

  const resolved: ResolvedAudioTrackPlan = {
    option,
    inputIndex,
    inputLabel,
    outputLabel,
    sourceStartFrame,
    streamLoop,
    notes
  };
  if (durationFrames !== undefined) {
    resolved.durationFrames = durationFrames;
  }
  if (loop !== undefined) {
    resolved.loop = loop;
  }
  return resolved;
}

/** Web Audio StereoPannerNode with an explicit two-channel input. */
export function buildPanFilter(pan: number): string {
  if (!Number.isFinite(pan) || pan < -1 || pan > 1)
    throw new Error("track.pan must be a finite number between -1 and 1.");
  if (pan === 0) return "anull";
  const angle = Math.abs(pan) * Math.PI / 2;
  const cross = Math.sin(angle).toFixed(12);
  const own = Math.cos(angle).toFixed(12);
  // Web Audio duplicates mono at unity. FFmpeg normally attenuates mono
  // by 3 dB on stereo upmix, so use the same center coefficient explicitly.
  const stereo = "pan=stereo|FL=FL+FC+0.707107*SL+0.707107*BL|FR=FR+FC+0.707107*SR+0.707107*BR,pan=stereo|";
  return stereo + (pan < 0
    ? `c0=c0+${cross}*c1|c1=${own}*c1`
    : `c0=${own}*c0|c1=c1+${cross}*c0`);
}

/** Sample-accurate, channel-preserving local gain for mix and editor PCM extraction. */
export function buildVolumeEnvelopeFilter(
  keys: NonNullable<KavioAudioTrack["volumeEnvelope"]>, fps: number, durationFrames?: number
): string {
  assertPositiveFiniteNumber(fps,"fps");
  if (durationFrames !== undefined) assertNonNegativeFrame(durationFrames,"durationFrames");
  if (!Array.isArray(keys) || keys.length < 1 || keys.length > 64)
    throw new Error("Expected 1 to 64 volumeEnvelope keys.");
  const terms: string[] = [];
  for (const [index,key] of keys.entries()) {
    const previous = keys[index-1];
    if (!key || !Number.isSafeInteger(key.frame) || key.frame < 0 || (previous && key.frame <= previous.frame) ||
        (durationFrames !== undefined && key.frame > durationFrames) ||
        !Number.isFinite(key.value) || key.value < 0 || key.value > 1 ||
        Object.keys(key).some(k => k !== "frame" && k !== "value"))
      throw new Error("Invalid volumeEnvelope key at index " + index);
    if (!previous) terms.push(String(key.value));
    else if (previous.value !== key.value) {
      const delta = key.value - previous.value;
      terms.push(`(${delta})*clip((t*${fps}-${previous.frame})/${key.frame-previous.frame},0,1)`);
    }
  }
  // Explicit conversion avoids a mono aeval -> stereo PCM negotiation crash
  // with FFmpeg 8.1.1 while preserving the original channel layout.
  return `aeval=exprs='val(ch)*clip(${terms.join("+")},0,1)':c=same,aresample=osf=fltp`;
}

function buildAudioTrackFilterChain(
  resolved: ResolvedAudioTrackPlan,
  options: FfmpegAudioMixPlanOptions,
  outputLabel: string
): FfmpegFilterChain {
  const track = resolved.option.track;
  // Input seeking already rebases PTS. Keep the leading gap of a delayed
  // soundtrack instead of moving its first sample to the start of the clip.
  const filters = [options.mixMode === "sum" ? "aresample=48000:async=1:first_pts=0" : "aresample=async=1:first_pts=0"];

  if (resolved.loop !== undefined) {
    const sampleRate = 48_000;
    const loopSamples = Math.max(1, Math.round(framesToSeconds(resolved.loop.segmentFrames, options.fps) * sampleRate));
    filters[0] = `aresample=${sampleRate}:async=1:first_pts=0`;
    filters.push(
      `aloop=loop=-1:size=${loopSamples}`,
      `atrim=duration=${formatFfmpegTimestamp(framesToSeconds(resolved.loop.outputFrames, options.fps))}`
    );
  }

  if (track.volume !== undefined) {
    assertNonNegativeFiniteNumber(track.volume, "track.volume");
    if (track.volume !== 1) {
      filters.push(`volume=${formatDecimal(track.volume)}`);
    }
  }

  // Apply after looping and before timeline delay. The envelope follows
  // elapsed track samples even when the source has wrapped or been trimmed.
  if (track.volumeEnvelope !== undefined) {
    filters.push(buildVolumeEnvelopeFilter(track.volumeEnvelope,options.fps,track.durationFrames));
  }

  if (track.pan !== undefined && track.pan !== 0) filters.push(buildPanFilter(track.pan));

  if (track.fadeInFrames !== undefined) {
    assertNonNegativeFrame(track.fadeInFrames, "track.fadeInFrames");
    if (track.fadeInFrames > 0) {
      filters.push(`afade=t=in:st=0:d=${formatFfmpegTimestamp(framesToSeconds(track.fadeInFrames, options.fps))}`);
    }
  }

  if (track.fadeOutFrames !== undefined) {
    assertNonNegativeFrame(track.fadeOutFrames, "track.fadeOutFrames");
    if (track.fadeOutFrames > 0) {
      if (resolved.durationFrames === undefined) {
        throw new Error(`Audio track "${track.id}" requires durationFrames or trimEndFrames to plan fadeOutFrames.`);
      }
      const fadeOutSeconds = framesToSeconds(track.fadeOutFrames, options.fps);
      const durationSeconds = framesToSeconds(resolved.durationFrames, options.fps);
      filters.push(
        `afade=t=out:st=${formatFfmpegTimestamp(Math.max(0, durationSeconds - fadeOutSeconds))}:d=${formatFfmpegTimestamp(fadeOutSeconds)}`
      );
    }
  }

  if (options.mixMode === "sum") {
    // All tracks have an explicit stereo clock before summing. Prevent
    // FFmpeg from dropping the right channel when the first input is mono.
    filters.push("aformat=sample_fmts=fltp:channel_layouts=stereo");
    if (track.startFrame > 0) filters.push(`adelay=${Math.round(track.startFrame * 48000 / options.fps)}S:all=1`);
  } else if (track.startFrame > 0) {
    filters.push(`adelay=${formatFfmpegTimestamp(framesToSeconds(track.startFrame, options.fps) * 1000)}:all=1`);
  }

  return createFilterChain([resolved.inputLabel], filters, outputLabel);
}

function findAudioTracksByRole(
  tracks: ResolvedAudioTrackPlan[],
  role: KavioAudioRole,
  excludingTrackId: string
): ResolvedAudioTrackPlan[] {
  const matching = tracks.filter((candidate) => candidate.option.track.id !== excludingTrackId && candidate.option.track.role === role);
  if (!matching.length) {
    throw new Error(`Audio ducking requires a track with role "${role}".`);
  }
  return matching;
}

function buildAudioSplitFilterChain(inputLabel: string, outputLabels: string[]): FfmpegFilterChain {
  const filter = `asplit=outputs=${outputLabels.length}`;
  return {
    inputLabels: [unbracketLabel(inputLabel)],
    filters: [filter],
    outputLabel: unbracketLabel(outputLabels[0]!),
    expression: `${bracketLabel(inputLabel)}${filter}${outputLabels.map(bracketLabel).join("")}`
  };
}

function buildAudioDuckingFilter(duck: KavioAudioDuck, fps: number): string {
  assertNonPositiveFiniteNumber(duck.amountDb, "duck.amountDb");
  const attackFrames = duck.attackFrames ?? 0;
  const releaseFrames = duck.releaseFrames ?? 0;
  assertNonNegativeFrame(attackFrames, "duck.attackFrames");
  assertNonNegativeFrame(releaseFrames, "duck.releaseFrames");
  const ratio = 20;
  // At a full-scale key, this threshold produces amountDb gain reduction at FFmpeg's maximum ratio.
  const threshold = Math.max(0.000976563, Math.pow(10, duck.amountDb / (20 * (1 - 1 / ratio))));
  const attackMs = Math.max(0.01, framesToSeconds(attackFrames, fps) * 1000);
  const releaseMs = Math.max(0.01, framesToSeconds(releaseFrames, fps) * 1000);
  return `sidechaincompress=threshold=${formatDecimal(threshold)}:ratio=${ratio}:attack=${formatDecimal(attackMs)}:release=${formatDecimal(releaseMs)}:knee=1:link=maximum:detection=peak`;
}

function buildLoudnessNormalizationFilter(options: boolean | FfmpegLoudnessNormalizationOptions | undefined): string {
  const normalizedOptions = typeof options === "object" ? options : {};
  const integratedLufs = normalizedOptions.integratedLufs ?? -14;
  const truePeakDb = normalizedOptions.truePeakDb ?? -1.5;
  const loudnessRange = normalizedOptions.loudnessRange ?? 11;
  assertFiniteNumber(integratedLufs, "integratedLufs");
  assertFiniteNumber(truePeakDb, "truePeakDb");
  assertPositiveFiniteNumber(loudnessRange, "loudnessRange");
  return `loudnorm=I=${formatDecimal(integratedLufs)}:TP=${formatDecimal(truePeakDb)}:LRA=${formatDecimal(loudnessRange)}`;
}

function createFilterChain(inputLabels: string[], filters: string[], outputLabel: string): FfmpegFilterChain {
  if (inputLabels.length === 0) {
    throw new Error("At least one filter input label is required.");
  }
  if (filters.length === 0) {
    throw new Error("At least one FFmpeg filter is required.");
  }

  return {
    inputLabels: inputLabels.map(unbracketLabel),
    filters: [...filters],
    outputLabel: unbracketLabel(outputLabel),
    expression: `${inputLabels.map(bracketLabel).join("")}${filters.join(",")}${bracketLabel(outputLabel)}`
  };
}

function buildOverlayEnableExpression(options: FfmpegOverlayCompositingOptions): string | undefined {
  if (options.startFrame === undefined && options.durationFrames === undefined) {
    return undefined;
  }
  if (options.fps === undefined) {
    throw new Error("fps is required when overlay startFrame or durationFrames is provided.");
  }

  const startFrame = options.startFrame ?? 0;
  assertNonNegativeFrame(startFrame, "startFrame");
  if (options.frameWindow) {
    if (options.durationFrames === undefined) return `gte(n,${startFrame})`;
    assertPositiveFrame(options.durationFrames, "durationFrames");
    return `between(n,${startFrame},${startFrame + options.durationFrames - 1})`;
  }
  const startSeconds = formatFfmpegTimestamp(framesToSeconds(startFrame, options.fps));

  if (options.durationFrames === undefined) {
    return `gte(t,${startSeconds})`;
  }

  assertPositiveFrame(options.durationFrames, "durationFrames");
  const endSeconds = formatFfmpegTimestamp(framesToSeconds(startFrame + options.durationFrames, options.fps));
  return `between(t,${startSeconds},${endSeconds})`;
}

function formatOverlayCoordinate(value: string | number): string {
  if (typeof value === "number") {
    assertFiniteNumber(value, "overlay coordinate");
    return formatDecimal(value);
  }

  if (value.length === 0) {
    throw new Error("Overlay coordinate expression must not be empty.");
  }
  return escapeFilterExpression(value);
}

function streamLabel(inputIndex: number, stream: "v" | "a"): string {
  assertNonNegativeFrame(inputIndex, "inputIndex");
  return `${inputIndex}:${stream}`;
}

function bracketLabel(label: string): string {
  const value = unbracketLabel(label);
  return `[${value}]`;
}

function unbracketLabel(label: string): string {
  if (label.startsWith("[") && label.endsWith("]")) {
    return label.slice(1, -1);
  }
  return label;
}

function sanitizeLabelPart(value: string): string {
  const normalized = value.trim().replaceAll(/[^A-Za-z0-9_]+/g, "_").replaceAll(/^_+|_+$/g, "");
  return normalized.length > 0 ? normalized : "layer";
}

function normalizeDimensions(dimensions: FfmpegDimensions): FfmpegDimensions {
  assertPositiveFrame(dimensions.width, "width");
  assertPositiveFrame(dimensions.height, "height");
  return { width: dimensions.width, height: dimensions.height };
}

function escapeFilterValue(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll(":", "\\:").replaceAll("'", "\\'");
}

function escapeFilterExpression(value: string): string {
  return escapeFilterValue(value).replaceAll(",", "\\,");
}

function cloneFilterChain(chain: FfmpegFilterChain): FfmpegFilterChain {
  return {
    inputLabels: [...chain.inputLabels],
    filters: [...chain.filters],
    outputLabel: chain.outputLabel,
    expression: chain.expression
  };
}

function withOptionalNotes<T extends FfmpegPlanStepBase>(step: T, notes: string[] | undefined): T {
  if (notes === undefined || notes.length === 0) {
    return step;
  }

  return { ...step, notes: [...notes] };
}

function formatDecimal(value: number): string {
  assertFiniteNumber(value, "value");
  if (Number.isInteger(value)) {
    return String(value);
  }

  return value.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
}

function assertPositiveFrame(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
}

function assertNonNegativeFrame(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer.`);
  }
}

function assertPositiveFiniteNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number.`);
  }
}

function assertNonNegativeFiniteNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative finite number.`);
  }
}

function assertNonPositiveFiniteNumber(value: number, name: string): void {
  if (!Number.isFinite(value) || value > 0) {
    throw new Error(`${name} must be a non-positive finite number.`);
  }
}

function assertNormalizedUnit(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be between 0 and 1.`);
  }
}

function assertFiniteNumber(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new Error(`${name} must be finite.`);
  }
}

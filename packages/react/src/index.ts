import {
  Children,
  createContext,
  createElement,
  isValidElement,
  useContext,
  type ComponentType,
  type ReactNode
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  PlaywrightDriver,
  createBrowserSession,
  createStableOutputName,
  evaluateEasing,
  type EasingValue,
  expandRenderBatch,
  renderBatch,
  type BrowserSession,
  type HtmlFrameRenderer,
  type PlaywrightDriverOptions,
  type RenderBatchInput,
  type RenderBatchItemResult,
  type RenderBatchOptions
} from "@kitsra/kavio-render";
import type { KavioDocument, KavioJsonValue, KavioPropsDefinition } from "@kitsra/kavio-schema";

export const KAVIO_REACT_PACKAGE = "@kitsra/kavio-react";

export interface ReactVideoConfig {
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
  composition: KavioDocument;
}

interface ReactFrameContextValue extends ReactVideoConfig {
  frame: number;
}

const ReactFrameContext = createContext<ReactFrameContextValue | null>(null);

export function useCurrentFrame(): number {
  return useReactFrameContext().frame;
}

export function useVideoConfig(): ReactVideoConfig {
  const { frame: _frame, ...config } = useReactFrameContext();
  return config;
}

export interface CreateReactFrameRendererOptions<Props extends object> {
  component: ComponentType<Props>;
  props: Props;
}

export function createReactFrameRenderer<Props extends object>(
  options: CreateReactFrameRendererOptions<Props>
): HtmlFrameRenderer {
  return (frame, composition) => renderToStaticMarkup(
    createElement(
      ReactFrameContext.Provider,
      { value: createFrameContext(frame, composition) },
      createElement(options.component, options.props)
    )
  );
}

export interface CreateReactPlaywrightDriverOptions<Props extends object>
  extends CreateReactFrameRendererOptions<Props> {
  styles?: string;
  playwright?: Omit<PlaywrightDriverOptions, "renderHtmlFrame" | "htmlStyles">;
}

export function createReactPlaywrightDriver<Props extends object>(
  options: CreateReactPlaywrightDriverOptions<Props>
): PlaywrightDriver {
  return new PlaywrightDriver({
    ...options.playwright,
    renderHtmlFrame: createReactFrameRenderer(options),
    ...(options.styles === undefined ? {} : { htmlStyles: options.styles })
  });
}

/** A lazily launched shared Chromium session for sequential React batch renders. */
export type ReactBrowserSession = BrowserSession;

/**
 * Creates a reusable browser session with the same deterministic React markup
 * configuration as createReactPlaywrightDriver. Call close() in a finally
 * block after renderBatch or a sequence of renderComposition calls.
 */
export function createReactBrowserSession<Props extends object>(
  options: CreateReactPlaywrightDriverOptions<Props>
): ReactBrowserSession {
  return createBrowserSession({
    ...options.playwright,
    renderHtmlFrame: createReactFrameRenderer(options),
    ...(options.styles === undefined ? {} : { htmlStyles: options.styles })
  });
}

/** Options for bounded, parallel React batch renders. */
export interface RenderReactBatchOptions<Props extends object = object> extends Omit<RenderBatchOptions, "driver" | "concurrency"> {
  /** Number of isolated, lazily launched Chromium sessions to retain. Defaults to one. */
  maxSessions?: number;
  /** Synchronously derives one complete, JSON-only prop object for each input row. */
  propsForRow?: (row: RenderBatchInput["rows"][number], index: number) => Props;
}

/** A batch result plus the original input-row index used for deterministic ordering. */
export interface ReactBatchItemResult extends RenderBatchItemResult {
  readonly rowIndex: number;
}

/**
 * Renders React batches using a bounded pool of independent browser sessions.
 * Each session remains sequential, preserving a page/context boundary per
 * render, while different source rows may render in parallel. Output names are
 * prefixed by immutable input row index, so worker scheduling cannot collide.
 */
export async function renderReactBatch<Props extends object>(
  input: RenderBatchInput,
  react: CreateReactPlaywrightDriverOptions<Props>,
  options: RenderReactBatchOptions<Props> = {}
): Promise<ReactBatchItemResult[]> {
  if (!Array.isArray(input.rows) || input.rows.length === 0) {
    throw new Error("React batch must include at least one prop row.");
  }
  const maxSessions = options.maxSessions ?? 1;
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1 || maxSessions > 32) {
    throw new Error("React batch maxSessions must be a whole number from 1 through 32.");
  }
  const prefix = input.outputNamePrefix === undefined ? "react" : input.outputNamePrefix;
  const digits = Math.max(4, String(input.rows.length - 1).length);
  const jobIds = preflightReactBatch(input, prefix, digits);
  const propsForRow = options.propsForRow;
  const rowProps = propsForRow === undefined ? undefined : input.rows.map((row, index) => {
    try {
      const snapshot = cloneJsonValue(row, new WeakSet<object>()) as typeof row;
      return freezeJsonObject(propsForRow(snapshot, index));
    } catch (error) {
      throw new Error(`React batch row ${index} props are invalid: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  const results = new Map<number, ReactBatchItemResult[]>();
  let nextRow = 0;
  let stop = false;
  const { maxSessions: _maxSessions, propsForRow: _propsForRow, ...renderOptions } = options;
  const browserRenderOptions = reactBrowserRenderOptions(renderOptions);

  const worker = async (): Promise<void> => {
    let session: ReactBrowserSession | undefined;
    let activeProps = react.props;
    const workerReact: CreateReactPlaywrightDriverOptions<Props> = {
      ...react,
      get props(): Props { return activeProps; }
    };
    try {
      while (!stop) {
        const rowIndex = nextRow;
        nextRow += 1;
        const row = input.rows[rowIndex];
        if (row === undefined) return;
        session ??= createReactBrowserSession(workerReact);
        activeProps = rowProps?.[rowIndex] ?? react.props;
        const rowPrefix = `${prefix}-react-row-${String(rowIndex).padStart(digits, "0")}`;
        const rowResults = await renderBatch({
          ...input,
          rows: [row],
          outputNamePrefix: rowPrefix
        }, {
          ...browserRenderOptions,
          driver: session.driver
        });
        results.set(rowIndex, rowResults.map((item, index) => ({ ...item, id: jobIds[rowIndex]![index]!, rowIndex })));
        if (options.failFast === true && rowResults.some((item) => !item.result.ok)) stop = true;
      }
    } finally {
      await session?.close();
    }
  };

  const settled = await Promise.allSettled(
    Array.from({ length: Math.min(maxSessions, input.rows.length) }, () => worker())
  );
  const failure = settled.find((outcome): outcome is PromiseRejectedResult => outcome.status === "rejected");
  if (failure !== undefined) throw failure.reason;
  return [...results.entries()]
    .sort(([left], [right]) => left - right)
    .flatMap(([, items]) => items);
}

function reactBrowserRenderOptions(options: Omit<RenderReactBatchOptions, "maxSessions" | "propsForRow">): Omit<RenderBatchOptions, "driver" | "concurrency"> {
  const requested = options.renderMode;
  if (requested !== undefined && requested !== "auto" && requested !== "browser-overlay") {
    throw new Error("React batch requires browser-overlay rendering; direct and native modes cannot render React markup.");
  }
  if (options.compositor !== undefined || options.nativeBinary !== undefined || options.nativeTimeoutMs !== undefined || options.hybridStatic === true) {
    throw new Error("React batch does not accept native rendering options.");
  }
  return { ...options, renderMode: "browser-overlay" };
}

function preflightReactBatch(input: RenderBatchInput, prefix: string, digits: number): string[][] {
  // Keep the canonical IDs for the full input. Isolated row renders would
  // otherwise all number their first row zero, making duplicate IDs ambiguous.
  const jobIds = input.rows.map(() => [] as string[]);
  const outputs = new Set<string>();
  for (const job of expandRenderBatch(input)) {
    const rowPrefix = `${prefix}-react-row-${String(job.rowIndex).padStart(digits, "0")}`;
    const output = createStableOutputName({
      prefix: rowPrefix,
      row: input.rows[job.rowIndex]!,
      rowIndex: 0,
      preset: job.preset,
      presetIndex: job.presetIndex
    }).toLowerCase();
    if (outputs.has(output)) throw new Error(`React batch output collision: ${output}.`);
    outputs.add(output);
    jobIds[job.rowIndex]!.push(job.id);
  }
  return jobIds;
}

function useReactFrameContext(): ReactFrameContextValue {
  const value = useContext(ReactFrameContext);
  if (value === null) {
    throw new Error("Kavio React frame hooks must be used inside a React frame renderer.");
  }
  return value;
}

function createFrameContext(frame: number, composition: KavioDocument): ReactFrameContextValue {
  return {
    frame,
    width: composition.composition.width,
    height: composition.composition.height,
    fps: composition.composition.fps,
    durationFrames: composition.composition.durationFrames,
    composition
  };
}

export type ReactFrameComponent<Props extends object = Record<string, never>> = ComponentType<Props>;

/** JSON-first metadata required to make a registered React composition renderable. */
export interface ReactCompositionMetadata {
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
}

export interface ReactPreparationContext<Props extends object> {
  props: Readonly<Props>;
  metadata: Readonly<ReactCompositionMetadata>;
  signal: AbortSignal;
  /**
   * Holds this composition's preparation open for callback-based local asset
   * work. Handles belong only to this preparation invocation.
   */
  delayRender(label?: string): ReactDelayRenderHandle;
  /** Releases a handle created by delayRender() in this same invocation. */
  continueRender(handle: ReactDelayRenderHandle): void;
  /**
   * Cancels this preparation with its original failure. Use this from a
   * callback that cannot return its failure through prepare().
   */
  cancelRender(error: Error): void;
}

/** An opaque, invocation-scoped hold returned by ReactPreparationContext.delayRender(). */
export interface ReactDelayRenderHandle {
  readonly label: string;
}

export interface ReactCompositionDefinition<Props extends object> {
  id: string;
  component: ComponentType<Props>;
  defaultProps: Props;
  /** Uses Kavio's portable prop vocabulary for static validation and tooling. */
  schema?: KavioPropsDefinition;
  metadata: ReactCompositionMetadata;
  /** Resolves dimensions or duration from already deterministic input props. */
  calculateMetadata?: (props: Readonly<Props>, signal: AbortSignal) => ReactCompositionMetadata | Promise<ReactCompositionMetadata>;
  /**
   * Await local asset preparation once before any frame renders. The callback
   * receives an abort signal and must not depend on frame number or wall time.
   */
  prepare?: (context: ReactPreparationContext<Props>) => void | Promise<void>;
}

export interface PreparedReactComposition<Props extends object> {
  definition: ReactCompositionDefinition<Props>;
  props: Readonly<Props>;
  metadata: Readonly<ReactCompositionMetadata>;
}

export interface PrepareReactCompositionOptions {
  signal?: AbortSignal;
  /** Bounds metadata and asset preparation. Defaults to 30 seconds. */
  timeoutMs?: number;
}

/** Defines a typed, serializable composition without registering global state. */
export function defineReactComposition<Props extends object>(definition: ReactCompositionDefinition<Props>): ReactCompositionDefinition<Props> {
  validateCompositionDefinition(definition);
  return Object.freeze({ ...definition, defaultProps: freezeJsonObject(definition.defaultProps) });
}

/** Local composition collection for explicit discovery by CLIs, editors, and agents. */
export function createReactCompositionRegistry<const Definitions extends readonly ReactCompositionDefinition<any>[]>(definitions: Definitions): {
  readonly ids: readonly Definitions[number]["id"][];
  get(id: string): Definitions[number] | undefined;
  require(id: string): Definitions[number];
  list(): readonly Definitions[number][];
} {
  const entries = new Map<string, Definitions[number]>();
  for (const definition of definitions) {
    validateCompositionDefinition(definition);
    if (entries.has(definition.id)) throw new Error(`Duplicate React composition id: ${definition.id}`);
    entries.set(definition.id, definition);
  }
  const list = Object.freeze([...entries.values()]) as readonly Definitions[number][];
  return Object.freeze({
    ids: Object.freeze([...entries.keys()]) as readonly Definitions[number]["id"][],
    get: (id: string) => entries.get(id),
    require: (id: string) => {
      const composition = entries.get(id);
      if (composition === undefined) throw new Error(`Unknown React composition id: ${id}`);
      return composition;
    },
    list: () => list
  });
}

/**
 * Resolves typed JSON props, optional dynamic metadata, and local preparation
 * once. It is intentionally outside React so static server rendering remains
 * frame-pure and effects are unnecessary.
 */
export async function prepareReactComposition<Props extends object>(
  definition: ReactCompositionDefinition<Props>,
  inputProps: Partial<Props> = {},
  options: PrepareReactCompositionOptions = {}
): Promise<PreparedReactComposition<Props>> {
  validateCompositionDefinition(definition);
  const props = freezeJsonObject({ ...definition.defaultProps, ...inputProps }) as Readonly<Props>;
  validateReactProps(props, definition.schema);
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2_147_483_647)
    throw new Error("React preparation timeoutMs must be a positive integer up to 2147483647.");
  const controller = new AbortController();
  let rejectAbort: (reason: unknown) => void = () => {};
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const cancel = (reason: Error): void => {
    if (controller.signal.aborted) return;
    controller.abort(reason);
    rejectAbort(reason);
  };
  const delayed = createReactPreparationDelays(cancel);
  const onAbort = () => {
    const reason = abortReason(options.signal?.reason);
    cancel(reason);
  };
  if (options.signal?.aborted === true) onAbort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const operation = async (): Promise<PreparedReactComposition<Props>> => {
      throwIfAborted(controller.signal);
      const metadata = Object.freeze(validateReactMetadata(
        definition.calculateMetadata === undefined
          ? definition.metadata
          : await definition.calculateMetadata(props, controller.signal)
      ));
      throwIfAborted(controller.signal);
      await definition.prepare?.({
        props,
        metadata,
        signal: controller.signal,
        delayRender: delayed.delayRender,
        continueRender: delayed.continueRender,
        cancelRender: delayed.cancelRender
      });
      throwIfAborted(controller.signal);
      await delayed.waitForPending(controller.signal);
      throwIfAborted(controller.signal);
      return Object.freeze({ definition, props, metadata });
    };
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new Error(delayed.timeoutMessage(timeoutMs)));
        reject(controller.signal.reason);
      }, timeoutMs);
    });
    return await Promise.race([operation(), timeout, aborted]);
  } catch (error) {
    // Let ongoing asset callbacks abandon work when a sibling loader fails.
    // Preserve the original rejection, including non-Error values.
    if (!controller.signal.aborted) controller.abort(error);
    throw error;
  } finally {
    delayed.close();
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/** Creates the frame renderer for a composition after preparation succeeds. */
export function createPreparedReactFrameRenderer<Props extends object>(prepared: PreparedReactComposition<Props>): HtmlFrameRenderer {
  return createReactFrameRenderer({ component: prepared.definition.component, props: prepared.props });
}

/** Props shared by frame-addressable containers. */
export interface SequenceProps {
  children?: ReactNode;
  /** Frame at which the child timeline starts in its parent's timeline. */
  from?: number;
  /** Number of parent frames for which the child is visible. */
  durationInFrames?: number;
}

/**
 * Places children on a local timeline. A nested useCurrentFrame() starts at
 * zero when the sequence becomes visible, while the document configuration
 * remains authoritative.
 */
export function Sequence({ children, from = 0, durationInFrames }: SequenceProps): ReactNode {
  const context = useReactFrameContext();
  assertFrameNumber(from, "Sequence from", true);
  if (durationInFrames !== undefined) assertFrameNumber(durationInFrames, "Sequence durationInFrames", false);
  if (context.frame < from || (durationInFrames !== undefined && context.frame >= from + durationInFrames)) {
    return null;
  }
  return createElement(
    ReactFrameContext.Provider,
    { value: { ...context, frame: context.frame - from } },
    children
  );
}

export interface LoopProps {
  children?: ReactNode;
  /** Length of one iteration in frames. */
  durationInFrames: number;
  /** Optional finite iteration count. Omit for an unbounded loop. */
  times?: number;
}

/** Repeats a local child timeline without relying on browser timers. */
export function Loop({ children, durationInFrames, times }: LoopProps): ReactNode {
  const context = useReactFrameContext();
  assertFrameNumber(durationInFrames, "Loop durationInFrames", false);
  if (times !== undefined) assertFrameNumber(times, "Loop times", false);
  if (times !== undefined && context.frame >= durationInFrames * times) return null;
  return createElement(
    ReactFrameContext.Provider,
    { value: { ...context, frame: positiveModulo(context.frame, durationInFrames) } },
    children
  );
}

export interface FreezeProps {
  children?: ReactNode;
  frame: number;
}

/** Renders children at a fixed local frame. */
export function Freeze({ children, frame }: FreezeProps): ReactNode {
  const context = useReactFrameContext();
  assertFrameNumber(frame, "Freeze frame", true);
  return createElement(ReactFrameContext.Provider, { value: { ...context, frame } }, children);
}

export interface SeriesSequenceProps extends SequenceProps {
  /** Adds a gap when positive or overlaps the next item when negative. */
  offset?: number;
}

function SeriesSequence({ children, from = 0, durationInFrames }: SeriesSequenceProps): ReactNode {
  return createElement(Sequence, { from, ...(durationInFrames === undefined ? {} : { durationInFrames }) }, children);
}

export interface SeriesProps {
  children?: ReactNode;
}

export type SeriesComponent = ComponentType<SeriesProps> & {
  Sequence: ComponentType<SeriesSequenceProps>;
};

/** Places Series.Sequence children consecutively on the current local timeline. */
export const Series: SeriesComponent = Object.assign(
  function Series({ children }: SeriesProps): ReactNode {
    let cursor = 0;
    return Children.map(children, (child) => {
      if (!isValidElement<SeriesSequenceProps>(child) || child.type !== SeriesSequence) {
        throw new Error("Series only accepts Series.Sequence children.");
      }
      const { durationInFrames, offset = 0 } = child.props;
      if (durationInFrames === undefined) throw new Error("Series.Sequence requires durationInFrames.");
      assertFrameNumber(durationInFrames, "Series.Sequence durationInFrames", false);
      if (!Number.isInteger(offset)) throw new Error("Series.Sequence offset must be an integer.");
      const positioned = createElement(Sequence, { from: cursor, durationInFrames }, child.props.children);
      cursor += durationInFrames + offset;
      return positioned;
    });
  },
  { Sequence: SeriesSequence }
);

export type ExtrapolateType = "extend" | "clamp" | "identity" | "wrap";

export interface InterpolateOptions {
  /** Apply a shared Kavio curve to every interval or one curve per interval. */
  easing?: EasingValue | readonly EasingValue[];
  extrapolateLeft?: ExtrapolateType;
  extrapolateRight?: ExtrapolateType;
}

/** Maps a scalar through ordered numeric stops with deterministic extrapolation. */
export function interpolate(input: number, inputRange: readonly number[], outputRange: readonly number[], options: InterpolateOptions = {}): number {
  assertFinite(input, "interpolate input");
  if (inputRange.length < 2 || inputRange.length !== outputRange.length) {
    throw new Error("interpolate requires equally sized input and output ranges with at least two values.");
  }
  for (let index = 0; index < inputRange.length; index += 1) {
    assertFinite(inputRange[index]!, "interpolate inputRange");
    assertFinite(outputRange[index]!, "interpolate outputRange");
    if (index > 0 && inputRange[index]! <= inputRange[index - 1]!) {
      throw new Error("interpolate inputRange must be strictly increasing.");
    }
  }
  const curves = options.easing;
  if (curves !== undefined && typeof curves !== "string" &&
      (!Array.isArray(curves) || curves.length !== inputRange.length - 1)) {
    throw new Error("interpolate requires one easing per interval.");
  }
  const left = options.extrapolateLeft ?? "clamp";
  const right = options.extrapolateRight ?? "clamp";
  const first = inputRange[0]!;
  const last = inputRange[inputRange.length - 1]!;
  const mode = input < first ? left : input > last ? right : "extend";
  if (mode === "identity" && (input < first || input > last)) return input;
  const value = mode === "clamp" ? Math.min(last, Math.max(first, input)) : mode === "wrap" ? wrap(input, first, last) : input;
  let segment = inputRange.length - 2;
  for (let index = 0; index < inputRange.length - 1; index += 1) {
    if (value <= inputRange[index + 1]!) {
      segment = index;
      break;
    }
  }
  const inputStart = inputRange[segment]!;
  const progress = (value - inputStart) / (inputRange[segment + 1]! - inputStart);
  const curve = typeof curves === "string" ? curves : curves?.[segment];
  // Extend is linear outside the domain. Core easing clamps progress to [0,1].
  const amount = curve === undefined || progress < 0 || progress > 1 ? progress : evaluateEasing(curve, progress);
  return outputRange[segment]! + (outputRange[segment + 1]! - outputRange[segment]!) * amount;
}

export interface SpringConfig {
  mass?: number;
  stiffness?: number;
  damping?: number;
}

export interface SpringOptions {
  frame: number;
  fps: number;
  config?: SpringConfig;
  delay?: number;
  reverse?: boolean;
}

/**
 * Deterministic unit spring based on the analytic damped oscillator solution.
 * It avoids wall-clock state and is suitable for server-side frame rendering.
 */
export function spring({ frame, fps, config = {}, delay = 0, reverse = false }: SpringOptions): number {
  assertFinite(frame, "spring frame");
  assertFrameNumber(fps, "spring fps", false);
  assertFrameNumber(delay, "spring delay", true);
  const mass = config.mass ?? 1;
  const stiffness = config.stiffness ?? 100;
  const damping = config.damping ?? 10;
  for (const [name, value] of [["spring mass", mass], ["spring stiffness", stiffness], ["spring damping", damping]] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive finite number.`);
  }
  const time = Math.max(0, frame - delay) / fps;
  const omega0 = Math.sqrt(stiffness / mass);
  const ratio = damping / (2 * Math.sqrt(stiffness * mass));
  let value: number;
  if (ratio < 1 - 1e-8) {
    const omegaD = omega0 * Math.sqrt(1 - ratio * ratio);
    value = 1 - Math.exp(-ratio * omega0 * time) * (Math.cos(omegaD * time) + (ratio * omega0 / omegaD) * Math.sin(omegaD * time));
  } else if (ratio <= 1 + 1e-8) {
    value = 1 - Math.exp(-omega0 * time) * (1 + omega0 * time);
  } else {
    const root = Math.sqrt(ratio * ratio - 1);
    const slow = -omega0 * (ratio - root);
    const fast = -omega0 * (ratio + root);
    value = 1 - ((fast * Math.exp(slow * time) - slow * Math.exp(fast * time)) / (fast - slow));
  }
  return reverse ? 1 - value : value;
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new Error(`${name} must be finite.`);
}

function assertFrameNumber(value: number, name: string, allowZero: boolean): void {
  if (!Number.isInteger(value) || value < (allowZero ? 0 : 1)) {
    throw new Error(`${name} must be a ${allowZero ? "non-negative" : "positive"} integer.`);
  }
}

function positiveModulo(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

function wrap(value: number, minimum: number, maximum: number): number {
  return minimum + positiveModulo(value - minimum, maximum - minimum);
}

function validateCompositionDefinition<Props extends object>(definition: ReactCompositionDefinition<Props>): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(definition.id)) {
    throw new Error("React composition id must contain letters, numbers, dots, underscores, or hyphens.");
  }
  if (typeof definition.component !== "function") throw new Error("React composition component must be a function.");
  validateReactMetadata(definition.metadata);
  validateReactProps(definition.defaultProps, definition.schema);
}

function validateReactMetadata(metadata: ReactCompositionMetadata): ReactCompositionMetadata {
  if (metadata === null || typeof metadata !== "object") {
    throw new Error("React composition metadata must be an object.");
  }
  const record = metadata as unknown as Record<string, unknown>;
  for (const name of ["width", "height", "fps", "durationFrames"] as const) {
    const value = record[name];
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new Error(`React composition metadata ${name} must be a positive integer.`);
    }
  }
  return {
    width: record.width as number,
    height: record.height as number,
    fps: record.fps as number,
    durationFrames: record.durationFrames as number
  };
}

function validateReactProps(props: object, schema: KavioPropsDefinition | undefined): void {
  if (!isJsonValue(props)) throw new Error("React composition props must be JSON-serializable.");
  if (schema === undefined) return;
  const record = props as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!(key in schema)) throw new Error(`React composition prop is not declared in schema: ${key}`);
  }
  for (const [key, rule] of Object.entries(schema)) {
    const value = record[key];
    if (value === undefined) {
      if (rule.required === true) throw new Error(`Missing required React composition prop: ${key}`);
      continue;
    }
    if (!matchesPropType(value, rule.type)) throw new Error(`React composition prop ${key} does not match schema type ${rule.type}.`);
    if (typeof value === "string" && rule.maxLength !== undefined && value.length > rule.maxLength) {
      throw new Error(`React composition prop ${key} exceeds maxLength.`);
    }
    if (typeof value === "number" && ((rule.min !== undefined && value < rule.min) || (rule.max !== undefined && value > rule.max))) {
      throw new Error(`React composition prop ${key} is outside its numeric bounds.`);
    }
    if (rule.options !== undefined && !rule.options.some((option) => Object.is(option, value))) {
      throw new Error(`React composition prop ${key} is not one of its allowed options.`);
    }
  }
}

function matchesPropType(value: unknown, type: KavioPropsDefinition[string]["type"]): boolean {
  switch (type) {
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "boolean": return typeof value === "boolean";
    case "string":
    case "color":
    case "url":
    case "asset":
    case "enum": return typeof value === "string";
  }
}

function isJsonValue(value: unknown): value is KavioJsonValue {
  try {
    cloneJsonValue(value, new WeakSet<object>());
    return true;
  } catch {
    return false;
  }
}

function freezeJsonObject<Props extends object>(value: Props): Props {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("React composition props must be a plain JSON object.");
  return cloneJsonValue(value, new WeakSet<object>()) as Props;
}

function cloneJsonValue(value: unknown, seen: WeakSet<object>): KavioJsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("React composition props cannot contain non-finite numbers.");
    return value;
  }
  if (typeof value !== "object") throw new Error("React composition props must be JSON-serializable.");
  if (seen.has(value)) throw new Error("React composition props cannot contain cyclic data.");
  seen.add(value);
  try {
    if (Array.isArray(value)) return Object.freeze(value.map((item) => cloneJsonValue(item, seen))) as unknown as KavioJsonValue;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("React composition props must use plain objects.");
    }
    // Define own data properties, including JSON keys named "__proto__".
    return Object.freeze(Object.fromEntries(
      Object.entries(value).map(([key,item])=>[key,cloneJsonValue(item,seen)])
    ));
  } finally {
    seen.delete(value);
  }
}

const reactDelayRenderOwner = Symbol("kavio.react.delayRender.owner");

type InternalReactDelayRenderHandle = ReactDelayRenderHandle & {
  readonly [reactDelayRenderOwner]: object;
};

interface ReactPreparationDelays {
  readonly delayRender: (label?: string) => ReactDelayRenderHandle;
  readonly continueRender: (handle: ReactDelayRenderHandle) => void;
  readonly cancelRender: (error: Error) => void;
  waitForPending(signal: AbortSignal): Promise<void>;
  timeoutMessage(timeoutMs: number): string;
  close(): void;
}

/**
 * Creates state only for one prepareReactComposition() call. In particular,
 * this deliberately does not mirror Remotion's process-global delay handles:
 * simultaneous local renders must not be able to release each other.
 */
function createReactPreparationDelays(cancelPreparation: (reason: Error) => void): ReactPreparationDelays {
  const owner = {};
  const pending = new Set<InternalReactDelayRenderHandle>();
  const released = new WeakSet<InternalReactDelayRenderHandle>();
  let closed = false;
  let nextLabel = 1;
  let notify: (() => void) | undefined;

  const wake = (): void => {
    const resolve = notify;
    notify = undefined;
    resolve?.();
  };

  const delayRender = (label?: string): ReactDelayRenderHandle => {
    if (closed) throw new Error("React delayRender context is no longer active.");
    if (label !== undefined && (typeof label !== "string" || label.trim().length === 0)) {
      throw new Error("React delayRender label must be a non-empty string when provided.");
    }
    const handle = Object.freeze({
      label: label?.trim() || `delay-${nextLabel++}`,
      [reactDelayRenderOwner]: owner
    }) as InternalReactDelayRenderHandle;
    pending.add(handle);
    return handle;
  };

  const continueRender = (candidate: ReactDelayRenderHandle): void => {
    const handle = candidate as InternalReactDelayRenderHandle;
    if (handle === null || typeof handle !== "object" || handle[reactDelayRenderOwner] !== owner) {
      throw new Error("React delayRender handle belongs to a different preparation.");
    }
    if (closed) throw new Error("React delayRender handle is stale because preparation is no longer active.");
    if (released.has(handle)) throw new Error(`React delayRender handle \"${handle.label}\" was already released.`);
    if (!pending.delete(handle)) {
      throw new Error("React delayRender handle is stale because it is not pending.");
    }
    released.add(handle);
    wake();
  };

  const cancelRender = (error: Error): void => {
    if (closed) throw new Error("React delayRender context is no longer active.");
    if (!(error instanceof Error)) throw new Error("React cancelRender requires an Error instance.");
    closed = true;
    pending.clear();
    wake();
    cancelPreparation(error);
  };

  const waitForPending = async (signal: AbortSignal): Promise<void> => {
    while (pending.size > 0) {
      throwIfAborted(signal);
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          cleanup();
          reject(signal.reason instanceof Error ? signal.reason : new Error("React composition preparation was aborted."));
        };
        const onRelease = (): void => {
          cleanup();
          resolve();
        };
        const cleanup = (): void => {
          if (notify === onRelease) notify = undefined;
          signal.removeEventListener("abort", onAbort);
        };
        notify = onRelease;
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
    }
  };

  return {
    delayRender,
    continueRender,
    cancelRender,
    waitForPending,
    timeoutMessage: (timeoutMs: number): string => {
      const labels = [...pending].map((handle) => handle.label);
      const suffix = labels.length === 0 ? "" : ` Pending delayRender handles: ${labels.join(", ")}.`;
      return `React composition preparation timed out after ${timeoutMs}ms.${suffix}`;
    },
    close: (): void => {
      closed = true;
      pending.clear();
      wake();
    }
  };
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error("React composition preparation was aborted.");
}

function abortReason(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error("React composition preparation was aborted.");
}

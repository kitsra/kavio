import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { KavioDocument } from "@kitsra/kavio-schema";
import {
  Freeze,
  Loop,
  Sequence,
  Series,
  createPreparedReactFrameRenderer,
  createReactBrowserSession,
  createReactCompositionRegistry,
  createReactFrameRenderer,
  defineReactComposition,
  interpolate,
  prepareReactComposition,
  spring,
  useCurrentFrame,
  useVideoConfig
} from "./index.js";

const composition: KavioDocument = {
  version: "0.1",
  composition: { width: 1280, height: 720, fps: 30, durationFrames: 90 },
  assets: {},
  layers: [],
  exports: [{ name: "main", format: "mp4", width: 1280, height: 720 }]
};

function Frame({ title }: { title: string }) {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  return createElement("main", { "data-frame": frame }, `${title}:${config.width}x${config.height}`);
}

const renderFrame = createReactFrameRenderer({ component: Frame, props: { title: "Demo" } });
const frame12 = await renderFrame(12, composition);
assertEqual(frame12, '<main data-frame="12">Demo:1280x720</main>', "renders frame context to static markup");
assertEqual(await renderFrame(12, composition), frame12, "same frame is deterministic");
assert((await renderFrame(13, composition)).includes('data-frame="13"'), "frame changes are observable");

const browserSession = createReactBrowserSession({ component: Frame, props: { title: "Pooled" } });
assert(browserSession.chromiumVersion === null, "browser session remains lazy until a render opens it");
assert(browserSession.driver !== undefined, "browser session exposes a reusable driver");
await browserSession.close();

function LocalFrame() {
  return createElement("span", { "data-local-frame": useCurrentFrame() });
}

const sequenceRenderer = createReactFrameRenderer({
  component: () => createElement(Sequence, { from: 10, durationInFrames: 3 }, createElement(LocalFrame)),
  props: {}
});
assertEqual(await sequenceRenderer(9, composition), "", "sequence hides children before its start");
assertEqual(await sequenceRenderer(10, composition), '<span data-local-frame="0"></span>', "sequence resets child frame");
assertEqual(await sequenceRenderer(13, composition), "", "sequence hides children at its end");

const loopRenderer = createReactFrameRenderer({
  component: () => createElement(Loop, { durationInFrames: 3, times: 3 }, createElement(LocalFrame)),
  props: {}
});
assertEqual(await loopRenderer(8, composition), '<span data-local-frame="2"></span>', "loop maps frames into its iteration");
assertEqual(await loopRenderer(9, composition), "", "finite loop ends after its iterations");

const freezeRenderer = createReactFrameRenderer({
  component: () => createElement(Freeze, { frame: 4 }, createElement(LocalFrame)),
  props: {}
});
assertEqual(await freezeRenderer(70, composition), '<span data-local-frame="4"></span>', "freeze fixes child frame");

const seriesRenderer = createReactFrameRenderer({
  component: () => createElement(
    Series,
    null,
    createElement(Series.Sequence, { durationInFrames: 2 }, createElement(LocalFrame)),
    createElement(Series.Sequence, { durationInFrames: 2 }, createElement(LocalFrame))
  ),
  props: {}
});
assertEqual(await seriesRenderer(0, composition), '<span data-local-frame="0"></span>', "series renders its first child");
assertEqual(await seriesRenderer(2, composition), '<span data-local-frame="0"></span>', "series starts the following child at zero");

assertNumberEqual(interpolate(5, [0, 10], [0, 100]), 50, "interpolate maps ranges linearly");
assertNumberEqual(interpolate(-2, [0, 10], [0, 100]), 0, "interpolate clamps by default");
assertNumberEqual(interpolate(12, [0, 10], [0, 100], { extrapolateRight: "wrap" }), 20, "interpolate supports wrapping");
for (const [frame, expected] of [[0, 0], [9, 0], [10, 8], [15, 15], [20, 16], [25, 20]] as const) {
  assertNumberEqual(interpolate(frame, [0,10,20], [0,8,16], {
    easing: ["hold","outCubic"], extrapolateRight: "extend"
  }), expected, "interpolate shared outgoing curves at " + frame);
}
assertNumberEqual(interpolate(5, [0,10], [0,8], {easing:"outCubic"}), 7, "single shared curve");
let badCurveCount = false;
try { interpolate(1, [0,1,2], [0,1,2], {easing:["linear"]}); } catch { badCurveCount = true; }
assert(badCurveCount, "interpolate rejects missing segment curves");
assertNumberEqual(spring({ frame: 0, fps: 30 }), 0, "spring starts at zero");
assert(spring({ frame: 120, fps: 30, config: { damping: 20 } }) > 0.99, "spring approaches one over time");
assertNumberEqual(spring({ frame: 0, fps: 30, reverse: true }), 1, "reverse spring starts at one");

interface RegisteredProps {
  title: string;
  duration: number;
}

const preparationEvents: string[] = [];
const registered = defineReactComposition<RegisteredProps>({
  id: "registered.demo",
  component: Frame,
  defaultProps: { title: "Default", duration: 12 },
  schema: {
    title: { type: "string", required: true, maxLength: 30 },
    duration: { type: "number", required: true, min: 1, max: 90 }
  },
  metadata: { width: 1280, height: 720, fps: 30, durationFrames: 12 },
  calculateMetadata: (props) => ({ width: 1280, height: 720, fps: 30, durationFrames: props.duration }),
  prepare: ({ props, metadata, signal }) => {
    assert(!signal.aborted, "prepare receives a live signal");
    preparationEvents.push(`${props.title}:${metadata.durationFrames}`);
  }
});
const registry = createReactCompositionRegistry([registered]);
assertEqual(registry.ids.join(","), "registered.demo", "registry lists composition ids");
assert(registry.require("registered.demo") === registered, "registry discovers definitions");
const prepared = await prepareReactComposition(registered, { title: "Ready", duration: 18 });
assertEqual(preparationEvents.join(","), "Ready:18", "preparation runs exactly once with resolved metadata");
assertEqual(prepared.metadata.durationFrames.toString(), "18", "dynamic metadata is resolved before rendering");
const preparedRenderer = createPreparedReactFrameRenderer(prepared);
assert((await preparedRenderer(1, composition)).includes("Ready"), "prepared renderer uses resolved typed props");

const aborted = new AbortController();
aborted.abort(new Error("expected cancellation"));
await assertRejects(
  () => prepareReactComposition(registered, {}, { signal: aborted.signal }),
  "expected cancellation",
  "preparation respects an already-aborted caller signal"
);
await assertRejects(
  () => prepareReactComposition({ ...registered, prepare: async () => { await wait(10); } }, {}, { timeoutMs: 1 }),
  "timed out",
  "preparation has a bounded timeout"
);
const immediateAbort = new AbortController();
const neverPreparing = prepareReactComposition(
  { ...registered, prepare: async () => new Promise<void>(() => {}) },
  {},
  { signal: immediateAbort.signal }
);
immediateAbort.abort(new Error("interrupt preparation"));
await assertRejects(
  () => neverPreparing,
  "interrupt preparation",
  "external abort rejects without waiting for a non-cooperative callback"
);

interface SnapshotProps {
  title: string;
  nested: { label: string };
}
const mutableDefaults: SnapshotProps = { title: "Snapshot", nested: { label: "original" } };
const snapshotComposition = defineReactComposition<SnapshotProps>({
  id: "snapshot",
  component: Frame,
  defaultProps: mutableDefaults,
  metadata: { width: 100, height: 100, fps: 30, durationFrames: 1 }
});
mutableDefaults.nested.label = "mutated";
const snapshotPrepared = await prepareReactComposition(snapshotComposition);
assertEqual(snapshotPrepared.props.nested.label, "original", "default props receive a deep JSON snapshot");
const cyclic: { value?: unknown } = {};
cyclic.value = cyclic;
await assertRejects(
  () => prepareReactComposition(registered, cyclic as never),
  "cyclic",
  "cyclic input props are rejected"
);
assertThrows(
  () => defineReactComposition({
    id: "invalid-date",
    component: Frame,
    defaultProps: { title: new Date() } as never,
    metadata: { width: 1, height: 1, fps: 30, durationFrames: 1 }
  }),
  "JSON-serializable",
  "non-plain props are rejected"
);
assertThrows(
  () => defineReactComposition({
    id: "missing-metadata",
    component: Frame,
    defaultProps: { title: "x" },
    metadata: {} as never
  }),
  "width",
  "metadata fields are validated at runtime"
);
const fractionalSeriesRenderer = createReactFrameRenderer({
  component: () => createElement(Series, null, createElement(Series.Sequence, { durationInFrames: 2, offset: 0.5 }, createElement(LocalFrame))),
  props: {}
});
assertThrows(() => { void fractionalSeriesRenderer(0, composition); }, "offset must be an integer", "series rejects fractional offsets");

let outsideProviderError = "";
try {
  renderToStaticMarkup(createElement(Frame, { title: "Invalid" }));
} catch (error) {
  outsideProviderError = error instanceof Error ? error.message : String(error);
}
assert(outsideProviderError.includes("inside a React frame renderer"), "hooks reject use outside the frame provider");

console.log("@kitsra/kavio-react self-check passed");

function assert(condition: boolean, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function assertEqual(actual: string, expected: string, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertNumberEqual(actual: number, expected: number, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${expected}, got ${actual}`);
  }
}

function assertThrows(operation: () => void, expected: string, message: string): void {
  try {
    operation();
  } catch (error) {
    assert(String(error).includes(expected), `${message}: ${String(error)}`);
    return;
  }
  throw new Error(`${message}: operation unexpectedly completed`);
}

async function assertRejects(operation: () => Promise<unknown>, expected: string, message: string): Promise<void> {
  try {
    await operation();
  } catch (error) {
    assert(String(error).includes(expected), `${message}: ${String(error)}`);
    return;
  }
  throw new Error(`${message}: operation unexpectedly resolved`);
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

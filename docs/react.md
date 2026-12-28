# React Rendering

`@kitsra/kavio-react` is an opt-in frame renderer for teams that want to build
visual layers as React components. It does not replace Kavio's JSON timeline:
the `KavioDocument` still owns dimensions, frame rate, duration, assets, audio,
export presets, validation, and FFmpeg execution.

## Install

```bash
corepack pnpm add @kitsra/kavio-react react react-dom
```

React and React DOM are peer dependencies. Browser capture still requires the
optional Playwright runtime described in [Rendering](rendering.md).

## Render A Component

```tsx
import { renderComposition } from "@kitsra/kavio-render";
import {
  createReactPlaywrightDriver,
  useCurrentFrame,
  useVideoConfig
} from "@kitsra/kavio-react";

function Headline({ children }: { children: string }) {
  const frame = useCurrentFrame();
  const { durationFrames } = useVideoConfig();
  const fadeIn = Math.min(1, frame / 12);
  const fadeOut = Math.min(1, (durationFrames - frame) / 12);

  return <h1 style={{ opacity: Math.min(fadeIn, fadeOut) }}>{children}</h1>;
}

const driver = createReactPlaywrightDriver({
  component: Headline,
  props: { children: "Built with Kavio" },
  styles: "body{display:grid;place-items:center}"
});

const result = await renderComposition(document, {
  preset: "main",
  renderMode: "browser-overlay",
  driver,
  captureParallelism: 4
});
```

Set `renderMode: "browser-overlay"` when supplying a React driver. `auto` may
choose FFmpeg-direct for an eligible JSON composition, which intentionally does
not capture custom browser markup.

## Frame API

- `useCurrentFrame()` returns the zero-based frame being rendered.
- `useVideoConfig()` returns `width`, `height`, `fps`, `durationFrames`, and the
  resolved `composition`.
- `createReactFrameRenderer(...)` returns the lower-level deterministic HTML
  callback accepted by `PlaywrightDriver`.
- `createReactPlaywrightDriver(...)` creates a ready-to-use browser driver and
  accepts optional static CSS and Playwright settings.

Components are rendered with `react-dom/server` to static markup for every
frame. Build all visual state from the current frame, props, and video config.
Effects, hydration, event handlers, client-side state, and Remotion APIs do not
run. Images and fonts are awaited before capture; remote asset availability can
still make a render nondeterministic, so prefer stable local or pinned assets.

## Timeline Components And Motion Helpers

`@kitsra/kavio-react` provides deterministic, server-rendered timing primitives.
They only change the frame observed by descendants. They do not create browser
timers or mutate the canonical Kavio document.

```tsx
import { Freeze, Loop, Sequence, Series, interpolate, spring, useCurrentFrame, useVideoConfig } from "@kitsra/kavio-react";

function Card() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const opacity = interpolate(frame, [0, 12], [0, 1]);
  const scale = 0.9 + spring({ frame, fps, config: { damping: 18 } }) * 0.1;
  return <div style={{ opacity, transform: `scale(${scale})` }}>Launch</div>;
}

export function Scene() {
  return (
    <Series>
      <Series.Sequence durationInFrames={45}><Card /></Series.Sequence>
      <Series.Sequence durationInFrames={30} offset={-6}>
        <Loop durationInFrames={10} times={3}><Card /></Loop>
      </Series.Sequence>
    </Series>
  );
}
```

- `Sequence` offsets a child timeline and hides it outside its frame range.
- `Series.Sequence` places child timelines consecutively. A positive `offset`
  creates a gap and a negative one overlaps the next child.
- `Loop` maps the current frame into a repeatable local range. `times` makes it
  finite.
- `Freeze` holds descendants at an explicit frame.
- `interpolate` supports `clamp` by default, plus `extend`, `identity`, and
  `wrap` extrapolation per side. Pass one [Kavio easing](animation.md#easing)
  or one curve per interval. For example,
  `interpolate(frame, [0, 10, 20], [0, 8, 16], { easing: ["hold", "outCubic"] })`
  returns zero through frame 9, jumps to 8 at frame 10 and reaches 15
  at frame 15. Outside the range, `extend` uses the linear slope of the
  nearest interval.
- `spring` is an analytic damped oscillator that accepts `frame`, `fps`, and
  `mass`, `stiffness`, and `damping`. It has no wall-clock state.

## Typed Composition Registry And Preparation

Define compositions as local, discoverable values. The optional schema uses the
portable Kavio property vocabulary so a CLI, editor, or agent can inspect the
same declaration without executing the component.

```ts
import {
  createPreparedReactFrameRenderer,
  createReactCompositionRegistry,
  defineReactComposition,
  prepareReactComposition
} from "@kitsra/kavio-react";

const intro = defineReactComposition({
  id: "brand.intro",
  component: Intro,
  defaultProps: { title: "Kavio", duration: 90 },
  schema: {
    title: { type: "string", required: true, maxLength: 80 },
    duration: { type: "number", required: true, min: 1, max: 9000 }
  },
  metadata: { width: 1920, height: 1080, fps: 30, durationFrames: 90 },
  calculateMetadata: (props) => ({
    width: 1920, height: 1080, fps: 30, durationFrames: props.duration
  }),
  prepare: async ({ props, signal }) => {
    await loadLocalAssets(props, signal);
  }
});

const registry = createReactCompositionRegistry([intro]);
const prepared = await prepareReactComposition(registry.require("brand.intro"), {
  title: "Release", duration: 120
});
const renderer = createPreparedReactFrameRenderer(prepared);
```

`prepareReactComposition` resolves defaults, validates JSON-serializable props,
calculates metadata, then runs `prepare` once before frame capture. It accepts
an `AbortSignal` and has a 30-second default timeout. Preparation callbacks
should use local or content-addressed assets, honor the signal, and return the
same result for the same props.

For callback APIs that cannot be awaited directly, the preparation context has
scoped `delayRender(label)`, `continueRender(handle)`, and
`cancelRender(error)` methods. The render
waits until every handle from that invocation is released. Handles are opaque:
they cannot release another composition's preparation, and are stale after a
failure, abort, timeout, or successful preparation. Timeout diagnostics list
the labels still pending. `cancelRender` immediately aborts the preparation
signal, closes all handles, and rejects with the supplied `Error`; use it to
surface a callback failure instead of leaving a hold until timeout.

```ts
prepare: ({ delayRender, continueRender, cancelRender, signal }) => {
  const decoded = delayRender("logo decode");
  decodeLocalLogo({ signal }, (error) => {
    if (signal.aborted) return;
    if (error) {
      cancelRender(error);
      return;
    }
    continueRender(decoded);
  });
}
```

The handles are local to `prepareReactComposition`; there is no global render
state. React effects and per-frame asynchronous loading remain unsupported
because they would make frame capture dependent on browser state.

## Browser Player

`@kitsra/kavio-react/player` is a browser-only React wrapper for the Kavio
preview controller. It does not import a browser renderer itself. Pass the
factory from `@kitsra/kavio-browser-renderer` so applications control their
browser bundle boundary.

```tsx
import { KavioPlayer } from "@kitsra/kavio-react/player";
import { createBrowserPreviewController } from "@kitsra/kavio-browser-renderer";

export function Preview({ composition, title }: { composition: KavioDocument; title: string }) {
  return (
    <KavioPlayer
      composition={composition}
      props={{ title }}
      createController={createBrowserPreviewController}
      controls
      loop
      muted={false}
      playbackRate={1.25}
      frame={0}
      videoProxies={{ heroVideo: "/proxies/hero-720p.mp4" }}
      onStateChange={(state) => console.log(state.frame, state.playing)}
      onAudioError={(trackId, message) => console.warn(trackId, message)}
      onError={(error) => console.error(error)}
    />
  );
}
```

Pass `volume={0.6}` for preview gain and `onPlaybackEvent` for
[transport notifications](preview.md#monitoring-and-transport-events).
The controller returned through `onController` also exposes optional
`requestFullscreen()` and `setVolume()` methods for compatible hosts.

The player creates and destroys one controller with the React lifecycle. It
reloads when `composition` or `export` changes and calls `updateProps` after a
successful load when `props` changes. `muted` and `playbackRate` are controlled
controller state. `frame` is a controlled, pause-and-wait seek; use
`seekTimeoutMs` to override its five-second default. `videoProxies` is a
preview-only asset-ID-to-local-URL map, suitable for lower-resolution editing
media, and does not alter the exported composition. `onAudioError` receives a
track ID and actionable browser decode/playback error. Setting `controls={false}`
renders only the stage.

`onController` receives the live controller for programmatic play, pause, seek,
mute, fullscreen, and preview-export methods supplied by the injected factory.
Current browser preview controllers expose `await controller.seekAndWait(frame,
timeoutMs?)`, which pauses and resolves with the rendered frame after visible
video has decoded. These newer methods are optional on the wrapper interface so
existing custom factories remain supported. Async completions after unmount or
replacement are ignored.

When `videoProxies`, `props`, and controlled `frame` change together, the
player applies them in content order: proxy reload, latest prop resolution, then
the pause-and-wait seek. Recreating an equivalent proxy object does not restart
or cancel an in-flight reload. Rapid proxy changes coalesce to the last map,
including a reversion to an earlier map. Removing `props` is also a new prepared
state, so a controlled frame cannot seek against prior resolved props. A
controlled `frame` deliberately takes precedence over `autoPlay`, leaving the
final preview paused at that frame.
Use this entry point only in a client component or a browser bundle.

## Performance

React markup generation and DOM replacement add work to every captured frame.
Use FFmpeg-direct for eligible JSON-only compositions, and use the React path
when component ergonomics or visual flexibility justify browser capture.
`captureParallelism` remains available because this renderer uses the standard
`PlaywrightDriver` contract. An injected React driver makes `renderBatch`
sequential and does not currently use the batch Chromium pool.

For a sequence of React jobs, use one React browser session. Its Chromium
process launches only when the first job opens, while each render still gets an
isolated browser context. Close the session in `finally` so a cancellation or
failed job releases the retained browser deterministically.

```ts
import { renderBatch } from "@kitsra/kavio-render";
import { createReactBrowserSession } from "@kitsra/kavio-react";

const session = createReactBrowserSession({ component: Headline, props: { children: "Built with Kavio" } });
try {
  await renderBatch(batchInput, {
    renderMode: "browser-overlay",
    driver: session.driver
  });
} finally {
  await session.close();
}
```

The shared driver makes injected React batches sequential. This preserves static
component isolation while retaining one lazy Chromium process across jobs.

For explicit bounded parallelism, use `renderReactBatch`. It creates at most
`maxSessions` isolated, lazily launched Chromium sessions. Each session still
processes its assigned rows sequentially. Results and job IDs follow the original input order regardless of worker scheduling. The helper adds a deterministic
input-row prefix to every output name, preventing parallel rows from writing
the same file, and closes every session on success, rendering failure, or a
thrown error. Existing `renderBatch` behavior is unchanged.

```ts
import { renderReactBatch } from "@kitsra/kavio-react";

const results = await renderReactBatch(
  { template, rows: customers.map((customer) => ({ id: customer.id, props: customer })) },
  { component: Headline, props: { theme: "brand" } },
  { outDir: "renders", maxSessions: 2, captureParallelism: 1 }
);
```

`maxSessions` is bounded from 1 through 32 and defaults to 1. React component
props configure the shared static renderer. For deterministic per-row React
personalization, provide synchronous `propsForRow(row, index)`, which returns a
complete JSON-only props object before any browser session launches. Every
worker updates its own sequential renderer immediately before a row, so props
cannot cross row or session boundaries.

```ts
await renderReactBatch(input, { component: Headline, props: { theme: "brand" } }, {
  maxSessions: 2,
  propsForRow: (row) => ({ theme: "brand", name: String(row.props.name) })
});
```

React batches always use `browser-overlay`. Supplying `renderMode: "auto"` is
resolved to `browser-overlay`. The helper rejects direct and native modes and native-only options because they would bypass React markup capture. Before any
browser launches, every row and preset is checked together, including JSON prop
data and case-insensitive output identities. Repeated row IDs (or omitted IDs)
remain valid because the deterministic original row index is part of each
output prefix.

## Agent Guidance

When an agent encounters a React component request:

1. Keep timing, exports, base media, and audio in a valid `KavioDocument`.
2. Express frame-dependent visuals through `useCurrentFrame()`.
3. Select `browser-overlay` explicitly and pass the React driver.
4. Prefer static CSS and deterministic props; do not depend on effects.
5. Inspect and test selected frames before running a full video encode.

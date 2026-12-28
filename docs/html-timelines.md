# Trusted HTML timelines (SDK)

Static HTML imports are intentionally inert: they reject scripts, inline event
handlers, media, navigation, and active embeds. CLI and MCP always use that
static path and cannot provide page code.

The SDK can instead opt into `createTrustedLocalHtmlDriver()` for a reviewed,
local composition that needs a deterministic JavaScript timeline. It still uses
an isolated offline Chromium context, a route allowlist, and a restrictive CSP.
Only declared same-origin assets are served; JavaScript must be an explicitly
declared local `.js` asset. No package or remote script is fetched by Kavio.

```ts
import {
  createTrustedLocalHtmlDriver,
  createGsapPausedTimelineSeek
} from "@kitsra/kavio-render";

const driver = await createTrustedLocalHtmlDriver("./title/index.html", {
  assets: { "timeline.js": "./title/timeline.js", "style.css": "./title/style.css" },
  setup: async page => {
    await page.evaluate("globalThis.timeline.pause()");
  },
  seek: createGsapPausedTimelineSeek("timeline"),
  timelineTimeoutMs: 5_000
});
```

`setup` runs once for the main page and once for every forked capture context.
`seek(page, { frame, fps, seconds })` runs for every sampled frame, including
out-of-order and repeated samples. It must set state from the supplied clock,
not elapsed wall time. Kavio pauses Web Animations before invoking it.

`createGsapPausedTimelineSeek()` is an adapter only: it expects a
GSAP-compatible timeline already exposed as `globalThis.timeline`, calls
`pause()` and then `time(seconds, false)`. Kavio does not bundle, download, or
otherwise provide GSAP. Missing or malformed timelines, rejected callbacks, and
callbacks exceeding `timelineTimeoutMs` fail the render with cleanup instead of
leaving a capture worker stuck.

A callback that has already started arbitrary host-side work cannot be forcibly
cancelled by JavaScript. After a timeout, however, Kavio revokes the page handle
given to that callback, so delayed callback code cannot issue another page
evaluation or alter a later sampled frame. Keep trusted callbacks small and
abort-aware for any work outside the provided page handle.

## Replay inspection

Use `inspectTrustedLocalHtml(document, htmlPath, { assets, setup, seek, frames: [0, 12, 24] })` from the render SDK for a reviewed timeline. It uses the same offline driver and callback limits as trusted capture. Static `inspectLocalHtml`, CLI and MCP inspection keep scripts disabled.

Both inspectors sample at most 12 distinct frames. Each frame is captured again in a second pass. An `UNSTABLE_FRAME` finding identifies each frame whose image hash changes. This checks repeatability within one page at the selected frames. It cannot prove repeatability at every frame or across machines.

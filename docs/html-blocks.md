# Inert local HTML blocks

Local HTML can compose reusable, inert blocks with an explicit SDK block map:

```ts
const driver = await createLocalHtmlDriver("./title.html", {
  blocks: {
    lowerThird: "./blocks/lower-third.html",
    logo: "./blocks/logo.html"
  }
});
```

Use placeholders in the parent or another declared block:

```html
<kavio-block name="lowerThird" start-frame="30" duration-frames="90"></kavio-block>
```

Each block is visible only during its half-open `[start-frame,
start-frame + duration-frames)` window. Its Web Animations timeline is sampled
from local frame zero, so out-of-order frame capture and forked workers produce
the same pixels.

Blocks remain under the ordinary static local-HTML rules: all files must be
local and explicitly mapped; scripts, event handlers, embeds, navigation, and
timed media are refused; Chromium is offline and route-allowlisted. CLI
`--html-blocks <json>` and MCP `htmlBlocks` accept the same name-to-local-path
map for inspect and render; they do not enable scripts or callbacks.

Missing block names, malformed placeholders, invalid integer frame windows,
cycles, more than 16 nested levels, more than 128 placeholders, or excessive
expanded content fail before a browser is opened. Do not use prototype-like
block names such as `constructor` or `toString`.

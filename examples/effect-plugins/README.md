# Declarative effect plugins v1

Load one of the bundled JSON examples as data. Supply a layer ID and pin
the plugin ID and positive integer revision in the edit request.

```js
import { applyEffectPlugin } from "@kitsra/kavio-render";
import { readFileSync } from "node:fs";

const preset = JSON.parse(readFileSync("examples/effect-plugins/soft-focus.json"));
const edited = applyEffectPlugin(document, preset, {
  id: "kavio.soft-focus", revision: 1, layerId: "subject", amount: 0.5
});
```

The function returns a new validated composition. Save the original for
undo and render the expanded document normally. The renderer needs no
plugin registry, package loader or network access. Only pass JSON data
from a reviewed source. The function does not sandbox JavaScript objects.

API version 1 allows one to five built-in effects. Blur radius is bounded
to 0–64 pixels. Brightness, contrast and saturation factors are 0–4.
Amount ranges from zero to one and interpolates from the neutral value.
Tint takes a six-digit hex color and requires amount one. Duplicate effect
types, unknown keys, missing layers and revision mismatches fail before
render. The engine's standard effect order and backend limits apply.
Increment revision when preset contents change and retain old files for
replay. A new interpretation of existing fields requires a new API version.

Run `KAVIO_EDITOR_E2E=1 node --test packages/render/test/effect-plugins.test.mjs`
after building. The test compares decoded pixels from a red control with
the monochrome render and checks the soft-focus parameters.

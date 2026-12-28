# Native shapes

Native rendering accepts `shape: "rect"` with a flat
fill, optional uniform `stroke`, and optional `radius`. Geometry follows the
browser renderer's `box-sizing: border-box` model: stroke is painted inside the
declared box and the radius is clamped to half the smaller dimension.

Use `shape: "circle"` with equal positive numeric pixel dimensions and omit
`radius`. The browser sets a 50% border radius and native rendering uses half
the resolved width, including half pixels for odd diameters. Fill, gradients,
inside strokes and transforms work as for rectangles. FFmpeg direct declines
circles. Existing rounded squares and capsules retain their original meaning.
Ellipses are still outside the layer schema.

Native radius is finite from 0 through 4096 pixels. Stroke width cannot exceed half the smaller explicit layer dimension.
Unstroked zero-radius rectangles retain the native solid-surface fast path.
Rounded or stroked rectangles use a retained anti-aliased RGBA surface and can
still use the existing transform, effects, and Metal retained-RGBA paths.

## Flat colors

Use hex, `transparent`, `rgb()` or `rgba()` for native fills, strokes,
text and caption ink, backgrounds, shadows, highlights, tint and transition
washes. For example, `rgba(255, 51, 0, 0.5)`, `rgb(100% 20% 0% / 50%)` and
`#ff330080` produce the same four bytes. The native output background must
be opaque. Gradient stops still require hex.

The shared core function `parsePaintColor` returns RGBA bytes or `undefined`.
Inputs are limited to 256 characters. Legacy comma syntax uses either
three percentages or three numbers. Space-separated syntax may mix them
and uses a slash before alpha. Finite channel values clamp to the CSS range
before rounding. Other named colors, variables and computed expressions
are outside this subset. Direct FFmpeg drawing accepts these colors on
eligible rectangles. Browser tint filters use the same byte conversion.

The CPU and Metal tests compare equivalent hex and functional colors on
each backend. The direct FFmpeg test compares every decoded frame. A
320×180 browser versus CPU export measured SSIM 0.999975 for the fill and
stroke fixture and 1.0 for the separate tint fixture. This covers the tested
sRGB paints only.

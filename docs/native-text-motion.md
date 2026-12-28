# Native text motion

The native renderer supports schema `textMotion` type `typeOn` with the
default or explicit `char`, `word`, `none`, or `line` split. It uses the shared core fragment and delay
helpers, including origin and stagger timing, then emits only frames where the
visible character range changes.

The layer retains the complete text and reuses a bounded cache of shaped layouts. Native visibility
filters glyph clusters by UTF-8 byte ranges, so hidden characters do not cause
the remaining text to reflow. Plans are limited to 16,384 changed samples and
each sample carries one coalesced byte range. The plan is conservatively capped
at 16 MiB before samples are allocated.

## Seeded scramble

`scramble` uses the browser's shared fragment timing, seed and character
sequence. The native compiler merges overlapping active intervals and emits
only changed text or visibility ranges. The settled frame holds through the
end of the layer. Glyphs can shift while substituted characters change width.
The CPU and Metal tests compare the settled pixels with static text. Exact
browser glyph positioning during substitution remains unverified.

Preflight limits each layer to 16,384 candidate samples and 16 KiB of text.
Scramble and animated fragment paint share a 16 MiB estimated plan budget per scene. Large or prolonged
scrambles should use browser rendering.

## Cascade and tracking

`cascade` translates and fades fragments from the selected direction.
`trackingIn` spreads them horizontally according to their origin and order.
Both use the same local clock, easing, opacity and translation as browser
preview. The native compiler retains completed text and emits records only
for active intervals. A long pause between words requires no extra samples.
At most 128 fragments may move together, with an absolute per-axis offset
of 16,384 pixels and up to 16,384 scheduled samples per layer.

## Highlight sweep

`highlightSweep` uses the browser's order and easing to select fragments.
It paints behind the glyphs with the supplied [flat color](native-shapes.md#flat-colors), or translucent
yellow by default. Contiguous frames with the same selection share a sample.
The limits are 128 simultaneously highlighted fragments and 16,384 candidate
frames per layer. Named colors other than `transparent` still require browser rendering.

All five motions support `char`, `word`, `line` and `none`. Moving text is
clipped to the native layer surface. Leave room inside the box for the
largest offsets. Native runs follow shaped UTF-8 glyph clusters. Kerning,
ligatures and line breaks may differ from individual DOM spans.
See [motion comparisons](../packages/render/test/native-fragment-motion.test.mjs)
for midpoint opacity, movement, timing, settled text and frame-window checks.

## Text placement

For an explicit line height, native layout rounds ascent and descent
separately and floors half of the remaining leading above the baseline.
Nearest-quarter-pixel horizontal positions carry into the next whole pixel
when rounding up at the end of a pixel. Re-rendering an older project can
move glyphs by one pixel. The default line-height policy is unchanged.
See the [Chromium comparison](benchmark-results.md#animated-text-alignment-on-m1-max-28-december-2026)
for the bundled Inter fixture. Other fonts and scripts can differ.

## Gradient text and captions

Set `style.gradient` on a title or caption layer. The paint uses the
[shape gradient format](schema.md#shape-paint-and-compositing). For example,
this style runs from orange at the left edge to blue at the right.

```json
{
  "fontFamily": "Inter",
  "fontSize": 56,
  "gradient": {
    "kind": "linear",
    "angle": 90,
    "stops": [
      { "offset": 0, "color": "#ff823e" },
      { "offset": 1, "color": "#488cff" }
    ]
  }
}
```

The layer border box defines the gradient, including padding. Animated
glyphs move through this shared paint. A radial gradient is centered on
the layer. The layer background, stroke and shadow keep their own colors.
For karaoke, specify a solid `style.highlight.color` for the active word.
The gradient continues across the inactive words. Browser and native
rasterization can differ at glyph edges. Older native binaries reject
the gradient field and require rebuilding.

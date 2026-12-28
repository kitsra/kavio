# Native caption highlight scale

Native captions support `style.highlight.scale` from 0 through 4 for active
word and line highlights. The renderer keeps the complete cached shaped layout
and uses its UTF-8 caret positions to transform only active paint around the
center of that shaped inline line box. Scale therefore does not reflow adjacent
words or change cue timing.

The native maximum is a bounded renderer limit. Values above 4 fail native
preflight instead of being silently clamped. Base and highlighted runs each clip their transformed mask to the caption surface. A zero scale hides the active run. A multi-line highlight uses the center of the combined shaped lines.

## Caption placement

The shared layout evaluator places captions with neither `position` nor
`anchor` at the bottom by default. Top and bottom use an eight percent
vertical inset rounded to whole pixels. Center and custom point placement
anchor the middle of the caption box. An explicit anchor or position
switches to ordinary layer coordinates, including position keyframes.
For safe-area placement, omitting width uses 86% of the export canvas rounded
to whole pixels. This default is shared by layout, timeline evaluation, browser
and native rendering. When an anchor or position is provided, native rendering needs explicit width.
For height, Kavio can infer a stable box for a continuous run of up to 64 inline cues with the same explicit line count.
Set `wrap: false`, give a unitless `lineHeight` that produces whole pixels with
the font size, and use whole-pixel padding. For example, 16 px type at 1.25
with 4 px padding gives 28 px for one line and 48 px for two explicit lines.
The core resolves the box before applying the anchor. Single-line timed words can use unscaled highlighting. Both renderers join the word spans with spaces. The evaluator bounds this calculation at 512 words and 16,384 UTF-16 code units across cue and displayed word text. Automatic wrapping, scaled word highlights, line or character limits, trailing line breaks, scaled multiline highlights and overlapping cues still need explicit native height. Browser layout can measure those cases. A [PNG comparison](../packages/render/test/native-safe-area.test.mjs)
checks the entire bottom caption background on browser, CPU and Metal.
Glyph rasterization can differ even when the box matches.

## Changing cue heights and gaps

For no-wrap inline captions, a native plan can reserve the tallest measured
box while preserving the browser’s per-cue height. The compiler measures
up to 4,096 non-overlapping cues, 32,768 displayed words and 1,048,576 UTF-16
code units per layer. Longer scripts can specify the height directly.
The per-frame layout API continues to return an intrinsic height for variable
runs, so browser preview uses its normal CSS layout.

A gap has no line box. With a background and 4 px padding, the browser
still paints an 8 px strip. Set padding to zero or omit the background for
fully transparent gaps. The [pixel tests](../packages/render/test/native-variable-captions.test.mjs)
compare bottom and center anchors across a one-line cue, silence and two lines.
Set an explicit height to combine these captions with a mask, blur or transition.

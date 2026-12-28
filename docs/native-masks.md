# Native masks

The CPU native backend supports static schema masks with `source.kind: "shape"`
and `shape: "rect"`, `"circle"`, or `"diamond"`. `opacity` is applied as
mask coverage and `invert` reverses coverage. Image mattes on static graphics can use [hybrid capture](hybrid.md).

The implementation follows the browser renderer's generated CSS exactly. The
circle uses the radial gradient's farthest-corner radius, with the browser's
50% to 50.5% feather. The existing `diamond` schema mask is a conic-gradient
with opposing diagonal quadrants; it is not an L1 geometric diamond. This is
intentional compatibility behavior and is covered against a real
`browser-overlay` render in `native-masks.test.mjs`.

Mask coverage is evaluated after source sampling and layer effects and before
source-over composition. Fixed layers retain their cached output frame; video,
captions, and animated transforms use the existing CPU compositor path.

Metal supports the same static shape-mask subset. The sibling helper identifies
itself with a required protocol handshake before accepting frame data, so an
older helper cannot silently misread the expanded layer records. Supported [color effects](native-effects.md) can be combined with masks. Strict Metal rejects other effects. `prefer-metal` allows CPU fallback with diagnostics.

## Procedural masks

The browser, CPU and Metal paths share a resolved mask plan. Use a
nonnegative integer `seed`. Linear masks use an explicit `direction` or
cycle through right, left, down and up according to the seed modulo four.
Both gradient types round `softness` to a whole percentage and cap the
transition half-width at 49 percentage points. The default is 12. Radial
gradients measure distance to the farthest corner.

Scanlines round `frequency` to a period of 2 through 256 layer pixels.
The first half of each period is visible, rounded down. The seed modulo
the period shifts the entire repeated image vertically. A nonintegral
number of periods in the layer height can produce a seam at the wrap.
Fractional layer positions interpolate neighboring rows. An odd-height
layer centered on an even-height canvas therefore has half-covered edges.

The Metal helper uses wire protocol 12 and shader revision 13. Rebuild both with
`sh metal/build.sh` from `native/` after building the release renderer.
The descriptor keeps the existing 128-byte layer record. Procedural masks
require no image upload. The browser comparison uses grayscale PNGs and
checks every pixel, including non-square gradients and shifted scanlines.

## Local image masks

Declare an image in `assets` and reference its identifier on the masked
layer. Omitted `mode` samples the alpha channel. Use the following mask
to turn a black and white image into a matte.

```json
{
  "source": { "kind": "asset", "asset": "matte", "mode": "luminance" },
  "opacity": 0.9
}
```

The native renderer decodes the first image frame once per masked layer at
its local dimensions. It retains one byte per pixel, up to 64 MiB total
in addition to the normal layer budget. The local input must be a regular
file no larger than 500 MiB. Image decoding limits inputs to 8,294,400
pixels. Luminance uses the weighted sum of red, green and blue with
coefficients 0.2126, 0.7152 and 0.0722 multiplied by source alpha.
Transformed layers sample the retained coverage with bilinear filtering.
The same image moves with a video layer while its source frames advance.
Masks clip blurred pixels at the layer border. Browser and native resampling
can differ near sharp boundaries.

Set `invert` on the mask to complement the sampled coverage before applying
mask opacity. Transparent source pixels become fully visible inside the layer.
Inversion never exposes blur padding outside it.

Animated mask media and independent track mattes
are unsupported. Both CPU and Metal can use a local image mask directly,
including on video. The Metal helper reads all mask planes into one shared
buffer at startup. The buffer has per-layer offsets that the helper checks
before submitting frames. The shader samples this buffer in local layer
coordinates, including when the source video stays on device. Image mask
preparation still decodes the matte on the CPU. CPU checkpoints include
matte bytes for active layer ranges. [Hybrid capture](hybrid.md) remains
available for otherwise browser-only static artwork.

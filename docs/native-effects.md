# Native layer effects

The native CPU renderer supports one each of these static layer effects:

- `blur` with a radius from 0 to 48 pixels
- `brightness`, `contrast`, and `saturate` from 0 to 4
- `tint` with a [flat color](native-shapes.md#flat-colors)

Effects use a fixed order: blur, transition wash and grayscale, then
brightness, contrast, saturation, and tint. Tint multiplies the source RGB
toward its color by the tint color alpha. This order is deterministic but is
not a claim of browser pixel equivalence.

Duplicate effects of a type are rejected. A layer blur cannot combine with a
blur-bearing transition because the single CPU blur budget would otherwise be
ambiguous.

Metal supports static shape, image and procedural masks plus `brightness`, `contrast`, `saturate`,
and `tint`; it also supports the transition-derived grayscale state used by
`grayscaleDissolve` and straight-alpha transition washes used by
`colorDissolve`, `dip`, `filmFlash`, and wash-only portions of `pushCut`.
It applies wash before grayscale and general color controls, then masks and
source-over composition. Inset wipes, circle and diamond irises, diagonal and clock wipes, bars, grids and tiles run on Metal. Bars, grid and tiles combined with a second clip require CPU compositing. Metal rejects unsupported transforms and unknown effect keys.

The Metal helper uses protocol 12 and checks both its helper version and the
matching revision 13 `composite.metal` shader sentinel before accepting layer records.
Rebuild the helper and shader together after native updates.

CPU and Metal use the same three pairs of horizontal and vertical box radii.
Metal pads each edge by three times the radius rounded up. It retains two private
RGBA16Float textures per blurred layer and recomputes when the source, wash,
padding or radii change. Moving a static layer can reuse its filtered pixels.
The maximum is eight blurred layers across the scene, 9,437,184 padded pixels
each and 256 MiB total scratch texel data, excluding device allocator overhead.
Strict Metal rejects a scene over budget. Only `prefer-metal` allows CPU fallback.
[Raw RGB tests](../packages/render/test/native-metal-blur.test.mjs) allow mean
absolute channel error up to 2.5 and peak error up to 14 on an 8-bit scale. The native
renderer remains sRGB and opaque-output only.

The browser preview and graphics overlay use the same order for static layer filters. Browser tint uses an sRGB color matrix. A decoded center-pixel comparison covers brightness, saturation, blur and alpha-weighted tint. This does not guarantee edge equivalence for CSS blur or the Rust approximation. Video planes supplied separately by FFmpeg cannot carry browser filters. Browser-overlay export rejects filtered video instead of dropping the effect. Use native CPU rendering for that case.

## Layer blending

CPU and Metal implement [nine blend modes](schema.md#shape-paint-and-compositing).
The compositor applies color processing, combines the straight source color
with the current opaque backdrop, then uses coverage and opacity to interpolate
between that blend result and the backdrop. Normal source-over keeps the
existing CPU fast path. Explicit Metal requests require a matching helper
and shader. The gradient texture is prepared once in Rust and reused on device.

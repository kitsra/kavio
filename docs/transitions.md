# Shared transition catalog

Browser preview and browser video rendering support all 36 transition names.
The experimental Rust renderer accepts all 36 names. Protocol 2 now carries optional corner and grayscale fields. Rebuild older executables before using them.
The schema exports `transitionTypes` for the full catalog. Native comparisons
and MCP use the renderer's `nativeTransitionTypes` list.

| Family | Transition names |
| --- | --- |
| Opacity / cut | `fade`, `crossfade`, `none`, `pushCut` |
| Translation | `slide`, `push`, `skewSlide`, `cameraWhip`, `cover`, `reveal` |
| Rotation / perspective | `spin`, `rotate`, `flip`, `bookFlip`, `pageCurlLite` |
| Scale / blur | `zoom`, `stretch`, `squeeze`, `blurDissolve`, `radialBlur`, `zoomBlur`, `zoomInOut`, `dreamyZoom` |
| Masks | `wipe`, `iris`, `clockWipe`, `barWipe`, `gridWipe`, `tileReveal`, `expandMask`, `letterboxReveal`, `diagonalWipe` |
| Color | `colorDissolve`, `dip`, `filmFlash`, `grayscaleDissolve` |

Use the same definition for `transitionIn` / `transitionOut`, or a presentation
plus timing in `transitionFromPrevious`. Durations are in frames. For example:

```ts
transition.pushCut({ durationFrames: 18, amount: 0.08, intensity: 0.18 });
transition.zoomInOut({ durationFrames: 18, amount: 0.3 });
transition.dreamyZoom({ durationFrames: 24, amount: 0.2, intensity: 4 });
transition.none({ durationFrames: 1 });
```

`none` leaves the layer unchanged. In an overlap the incoming layer therefore
covers the previous layer immediately. `pushCut` switches visibility at the
midpoint of eased progress, with a scale punch and a short optional color flash.
`zoomInOut` fades while scaling toward each clip's hidden end. `dreamyZoom`
combines fade, zoom, slight rotation, blur, and a white wash. For predictable
editorial cut timing, use linear timing. These are original Kavio recipes
inspired by [Remotion's presentations](https://www.remotion.dev/docs/transitions/presentations/),
with Kavio's existing parameters; they do not import Remotion code or promise
Remotion parameter compatibility. No dependency was added.

Existing Kavio options already cover Remotion's fade, slide, wipe, flip, clock
wipe, iris, book flip, and zoom blur categories. Ripple, crosswarp, cross zoom,
and cube are candidates for a later displacement/3D pass. They are not exposed
as supported transitions today. The current `radialBlur` remains a Gaussian
blur plus scale recipe; it is not a radial sampling shader.

## Native limits

Rust supports hex wash colors and up to 48px transition blur, with bounded
scratch buffers. It approximates browser blur and edge antialiasing, so outputs
are not pixel-identical. General layer masks/effects, video and caption layers,
custom fonts, and transparent final output retain the limitations in the
[native renderer guide](../native/README.md). Native tracks require one clip per
layer and matching clip/layer timing. Rebuild the native binary for protocol 2.

The browser bar/grid/tile mask positions now account for CSS percentages being
relative to the remaining space. Completed cells span the whole layer instead
of bunching toward the top left.

## Reproduce and review

After building TypeScript and the optional native executable:

```sh
node scripts/compare-transitions.mjs
node scripts/compare-transitions.mjs --tracks
node scripts/compare-transitions.mjs --variants
```

The script uses existing FFmpeg and Chromium, generates local patterned images,
validates the composition, renders both engines, verifies exact decoded frame
counts, and compares every frame. It writes a selectable browser/native player,
individual clips, a contact sheet, composition JSON, and per-frame errors into
`.cache/transitions`, `.cache/transitions-tracks`, or `.cache/transitions-variants`.
Open `index.html` locally or serve its folder. `--report-only` rebuilds the report
and clips from existing rendered videos.

The original benchmark checked 32 entrances/exits, 32 track overlaps, and 45 variants
covering four directions, both axes, diamond masks, 2×2 grids, and an alpha wash.
At 192×128, 24fps, linear timing on an Apple M1 Max, the initial 768-frame
entrance/exit run took 11.93s browser / 1.40s native. This is a single small
showcase run, not a general throughput benchmark. Mean absolute RGB errors
across transition families were 0.26–2.32 on a 0–255 scale. All cases passed
mean error <3 and worst-frame error <8. The JSON retains individual frame
errors so endpoint failures cannot disappear into an overall average.

The 27 December 2026 suite passed all 36 entrances/exits, all 36 overlap cases and 49 variants, including each diagonal corner. At 192×128, the diagonal wipe and grayscale dissolve entrance/exit means were 0.332 and 0.575 RGB levels respectively. The overlap means were 0.469 and 0.705. This validates the tested imagery and timings. It does not imply support for arbitrary video track retiming.

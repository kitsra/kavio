# Static browser layers in a native export

Use `kavio render document.json --render-mode native --hybrid-static --out renders` or pass `renderMode: "native", hybridStatic: true` to the SDK or MCP. The default and automatic backend choices are unchanged.

Kavio checks the resolved export before opening a browser. Supported layers stay native. An unsupported static text or shape layer is captured once at its first active frame on a transparent canvas. Kavio keeps each capture in a separate stacking slot and passes the PNG to the native image decoder. Original start, end and z-order survive. A shared Chromium session handles up to eight such layers. Static planes use full output-sized RGBA surfaces within the ordinary native memory budget. The temporary directory is removed on success, cancellation and failure.

For a shape with keyframes and no layer effects, the browser captures only
the untransformed shape at its resolved integral pixel size. Rust then applies
the original anchor, x/y, scale, rotation and opacity from the shared timeline.
An initially off-screen or invisible shape can move into view. A text plane
with only opacity keys uses a full transparent canvas so ink outside its
layout box survives. Rust applies its opacity after capture.

Local image masks can be captured with a static shape or text plane.
Use `{"source":{"kind":"asset","asset":"matte","mode":"luminance"}}` to
multiply the image brightness by its alpha. Omit `mode` for alpha only.
Only the declared mask image and any text fonts are served to the plane.
The mask follows the captured shape when the native compositor moves it.
Set `invert: true` on the mask to reverse coverage before capture.
Video mattes and independently animated mattes are unsupported.

The path refuses changing artwork, track-linked graphics, custom drivers, nonlocal font sources and unsupported media. It cannot flatten an effect that depends on a neighboring layer. Text rendered by Chromium inherits that machine's available fonts. Supply local font assets for repeatable output. The browser preparation time counts toward the native timeout.

Use MCP `plan_render` to see `browserLayers` before execution. The SDK's `planStaticHybrid(view)` expects a resolved, validated export. Its image paths are deliberately empty until capture. Runtime results report `native.browserLayers`, `native.browserCaptureMs`, Chromium revision and the actual compositor. An eligible native-only composition opens no browser.

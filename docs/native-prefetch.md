# Native software video prefetch

Software video decoding normally reads only the frame requested by the timeline.
Use `--render-mode native --decoder software-prefetch` or set
`renderMode: "native", decoder: "software-prefetch"` in the SDK or MCP.
An explicit request requires native confirmation in the export statistics.
The older process-wide `KAVIO_SOFTWARE_PREFETCH=1` switch remains available.
Both paths retain one additional decoded RGBA frame per
forward software-video layer. This lets FFmpeg decode while CPU compositing
uses the current frame.

The mode is rejected for VideoToolbox, device-video export, or any scene with
no non-looping forward video layer. Reverse and [repeating layers](rendering.md#looped-footage)
use bounded windows instead. It is also rejected where current retained surfaces plus the extra frame
per forward video layer would exceed 256 MiB. It is not enabled automatically and does not
change source sampling, VFR normalization, offsets, rates, or strict EOF
behavior. A zero-capacity handoff keeps exactly two RGBA buffers per admitted
source: the renderer's current frame and one producer spare. It preserves
order, reads no farther than one frame ahead, and closes either handoff wait
before killing and joining the decoder reader during early cancellation.

Use this only after measuring representative compositions. It overlaps decode
and CPU work, but can add scheduling overhead for small scenes.

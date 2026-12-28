# Resuming a native CPU export

For short jobs, enable verified frame checkpoints explicitly.

```sh
node packages/cli/dist/index.js render packages/cli/test/fixtures/direct-render-composition.json --render-mode native --native-checkpoints --out renders/example --json
```

Repeat the command in the same output directory after an interruption.
The SDK options for `renderComposition` and `renderBatch` and the MCP inputs
for `plan_render` and `render` are `renderMode: "native", nativeCheckpoints: true`.
Read `native.checkpoints.hits` and `misses` from the result.
Audio and encoding restart from the beginning. A PNG sequence still needs
a fresh output directory for its numbered frames. The checkpoint directory
lives beside it under the parent output directory.

Kavio hashes the Rust and FFmpeg binaries, local font files and source assets.
Image masks are hashed by file contents. Replacing a matte at the same
path invalidates the segments that use it, including held state samples.
Each key also includes the active ordered layers, their retained states and
caption changes for the absolute frame interval. A graphic confined to one
interval can change without invalidating unrelated intervals. A replacement
file at an unchanged path invalidates every affected interval. Dependencies
must stay fixed while a job runs. Use a private local output directory.
Compressed RGB may contain sensitive footage. Remove `.kavio-checkpoints`
when reuse is no longer needed. There is no automatic eviction across jobs.

Each cache entry contains an interval key, a checksum and losslessly compressed
RGB. The renderer publishes a complete entry by local rename after checking the
native frame count and range. It verifies the size and decompressed checksum
before reuse. Incomplete writes do not replace verified entries.

The default raw job limit is 512 MiB. Segments contain up to 120 frames and
32 MiB raw. A cache miss starts an independent CPU process which can decode
from the beginning of a source. This can be slower than uninterrupted rendering
and is intended for bounded jobs. Hardware compositing, hardware decode, hybrid
planes and PNG stills are excluded. The final video encoder can use VideoToolbox.

The lower-level SDK `streamCheckpointedNativeFrames` takes a compiled scene,
binary path, private directory, asynchronous `onChunk` and optional
`signal`, `onSegment`, `segmentFrames`, `timeoutMs` and `maxRawBytes`.
It replays every frame in order including cache hits. Its output can feed a
new encoder or a deterministic comparison. The raw budget bounds one job
before compression and excludes older entries, filesystem overhead and metadata.

The timeout covers input hashing, range generation and downstream delivery,
including a stalled consumer on a fully cached render. Cancellation stops
delivery of subsequent ranges. The caller owns cleanup of any work already
started inside its callback. A range published before cancellation can be
verified and reused by the next render.

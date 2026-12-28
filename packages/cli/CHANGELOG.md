# @kitsra/kavio-cli

## 0.5.0

### Minor Changes

- d3a9765: Inspect local edit projects and preview or save revision-checked scene and transcript changes with edit-inspect and edit-apply. Document the CLI workflow in the portable agent skill.

  Expose the shared recording editor SDK, bounded transcript queries and five root-scoped MCP tools for inspecting, planning, saving and rendering edits.

- d3a9765: Add change-aware edit review, visual checks, repair proposals and export verification. Expand timeline editing, caption shaping and word highlighting, animation controls and render backend selection. Support optional native rendering with a separately provisioned executable. Software encoding remains the default for repeatable exports.
- d3a9765: Use FFmpeg directly for eligible video-only recording scenes and preserve Chromium for overlays. Report backend counts and provide a forced browser mode. Align review scene seeks to the export frame grid.
- d3a9765: Add workflow-specific local diagnostics with a Chromium frame probe and recovery hints. Support a host-selected Chromium executable for rendering and layout audit, and include doctor guidance in the portable skill.

  Verify H.264 and AAC export with a temporary three-frame sample in CLI, SDK and MCP diagnostics. Report stage-specific recovery hints and reject missing Chromium overrides before allocating a browser profile.

- d3a9765: Add shared recording history with retry-safe commits, checkout and restore. Use the same transcript cuts in the offline editor and agent operations. Expose opt-in media fingerprints and stable word identifiers through the CLI and SDK.

  Bound shared project history by committed generation count and stored bytes in MCP. Keep checkout, inspection and exact retries available after the limit is reached.

- d3a9765: Add opt-in editor protocol 1 for local clients. Reject invalid compositions and unsupported version overrides during no-op migration.
- d3a9765: Allow edit-render to check an inspected revision before export and return the rendered revision. Support per-job private caches for cancellable Python renders and update the portable editing workflow.
- d3a9765: Add local Faster Whisper transcription, timed captions, waveform and transcript editing, silence trimming, and multi-source incremental rendering with indexed captions, a reusable browser session and coordinated cache pruning.

  Add keyframed motion layers, opt-in Apple VideoToolbox H.264 encoding, and timestamp-aware frame conversion for trimmed video.

- d3a9765: Create portrait revisions with speaker-aware crops, manual intervals and wide fallback. Use supplied face samples or optional local Apple Vision detection. Preserve framing during offline review, timeline edits and export.
- d3a9765: Search timed phrases across repeated footage from the SDK, CLI and MCP. Analyze shot changes and speaker turns using separate local caches, isolated microphone channels, RTTM or application-provided adapters. Preview reversible pause and filler cuts for individual occurrences.
- d3a9765: Apply reusable caption and nameplate styles to recording projects. Add editable lower thirds and group timed captions according to available width in both offline review and export.
- d3a9765: Shortlist matching transcript sentences and turn selected IDs into revision-bound edit batches through the SDK, CLI and MCP. Preserve scene automation and rebase independent audio over selected excerpts. Preserve the end of a ducked track after multiple voiceovers finish.
- d3a9765: Add optional loudness targeting and short join fades for recording exports. Verify the encoded soundtrack, flag missed targets and reuse unchanged video across audio revisions.

  Expose scene gain, pan, mute and local volume automation through revision-bound edits. Preserve envelope timing through splits, word cuts and range edits in the agent tools and offline editor.

- d3a9765: Expose createEditPlanner for read-only model proposals scoped to a host-selected project and revision. Add set_scene_range for replacing both source boundaries without restoring removed speech or crossing recordings.
- d3a9765: Audit browser text layout, local assets, audio peaks and stream timing. Flag interior audio gaps and overlaps even when both streams have matching endpoints. Locate clipping on the presentation timeline. Extract bounded storyboards from decoded output frames with join pairs and per-image hashes. Expose both workflows through the editing SDK, CLI and MCP.
- d3a9765: Create recording projects through the editor SDK or the root-scoped ingest_edit MCP tool. Share source timing and cut planning with the CLI.

  Share local readiness checks with the SDK and MCP. Add MCP recording identification, local analysis and speaker search. Accept private CLI search phrases on stdin.

### Patch Changes

- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
- Updated dependencies [d3a9765]
  - @kitsra/kavio-render@0.5.0
  - @kitsra/kavio-schema@0.5.0
  - @kitsra/kavio-core@0.5.0
  - @kitsra/kavio-builder@0.5.0

## 0.4.1

### Patch Changes

- 8683091: Add portable cover, reveal, diagonal-wipe, and grayscale-dissolve transitions
  with deterministic browser rendering and equivalent FFmpeg-direct mappings.
  Default-count bar wipes can now use FFmpeg-direct, while custom grids retain the
  browser fallback. Composition inspection reports browser and native support for
  each transition window.
- 8683091: Improve rendering performance and quality with automatic direct-render selection,
  capture and batch browser reuse, PNG-sequence export, FFmpeg 8 diagnostics,
  direct-render discovery, transition fixes, quality gates, and executable audio
  loop/sidechain behavior.
- Updated dependencies [8683091]
- Updated dependencies [8683091]
- Updated dependencies [8683091]
- Updated dependencies [8683091]
- Updated dependencies [8683091]
  - @kitsra/kavio-render@0.4.1
  - @kitsra/kavio-builder@0.4.1
  - @kitsra/kavio-schema@0.4.1
  - @kitsra/kavio-core@0.4.1

## 0.4.0

### Minor Changes

- a6b1fa0: Add FFmpeg-direct rendering for full-frame image sequences with linear scale
  push-in motion, layer fades, and transition-track crossfades. The CLI can now
  select the direct render mode for supported slideshow compositions, transition
  series timing defaults are normalized for exact overlap windows, and the bundled
  Kavio AI skill documents the faster transition-track authoring path.

### Patch Changes

- Updated dependencies [a6b1fa0]
  - @kitsra/kavio-render@0.4.0
  - @kitsra/kavio-core@0.4.0
  - @kitsra/kavio-builder@0.4.0
  - @kitsra/kavio-schema@0.4.0

## 0.3.0

### Patch Changes

- Updated dependencies [d2c8586]
- Updated dependencies [d2c8586]
- Updated dependencies [d2c8586]
  - @kitsra/kavio-schema@0.3.0
  - @kitsra/kavio-render@0.3.0
  - @kitsra/kavio-builder@0.3.0
  - @kitsra/kavio-core@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [9bcc8cb]
- Updated dependencies [9bcc8cb]
- Updated dependencies [9bcc8cb]
  - @kitsra/kavio-render@0.2.0
  - @kitsra/kavio-schema@0.2.0
  - @kitsra/kavio-core@0.2.0
  - @kitsra/kavio-builder@0.2.0

## 0.1.3

### Patch Changes

- @kitsra/kavio-schema@0.1.3
- @kitsra/kavio-core@0.1.3
- @kitsra/kavio-render@0.1.3
- @kitsra/kavio-builder@0.1.3

## 0.1.2

### Patch Changes

- bb2410f: Publish package README metadata for npm package pages.
- Updated dependencies [bb2410f]
  - @kitsra/kavio-builder@0.1.2
  - @kitsra/kavio-core@0.1.2
  - @kitsra/kavio-render@0.1.2
  - @kitsra/kavio-schema@0.1.2

## 0.1.1

### Patch Changes

- 38e0355: Add package README files so npm package pages include getting-started guidance.
- Updated dependencies [38e0355]
  - @kitsra/kavio-builder@0.1.1
  - @kitsra/kavio-core@0.1.1
  - @kitsra/kavio-render@0.1.1
  - @kitsra/kavio-schema@0.1.1

## 0.1.0

### Minor Changes

- a00f0c3: First published release of the Kavio packages: JSON-first programmable video
  engine with schema, timeline core, TypeScript builder, browser preview runtime,
  render pipeline, CLI, and MCP server.

### Patch Changes

- Updated dependencies [a00f0c3]
  - @kitsra/kavio-schema@0.1.0
  - @kitsra/kavio-core@0.1.0
  - @kitsra/kavio-render@0.1.0
  - @kitsra/kavio-builder@0.1.0

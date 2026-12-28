# Kavio Documentation

Kavio is a pre-release, agent-first video engine with a versioned JSON
composition format. Start with [a recording edit](agent-edits.md), connect
an [MCP host](mcp.md), or inspect a cut in the [local editor](local-editor.md).
The [agent-first backlog](agentic-video-roadmap.md) tracks priorities.

## Engineering status

- [Media bin](editor-media.md), [waveform zoom](editor-zoom.md) and [shuttle shortcuts](editor-shuttle.md)
- [OpenTimelineIO cut interchange](otio.md)
- [Nested local HTML blocks](html-blocks.md)
- [Shape masks](native-masks.md) and [layer effects](native-effects.md)
- [Hybrid static graphics](hybrid.md)
- [Native text motion](native-text-motion.md)
- [Subtitle conversion](subtitle-conversion.md)
- [Trusted HTML timelines](html-timelines.md)

- [Editor diagnostics and packed release checks](editor-release.md)

- [Layout, audio and storyboard checks](quality-audit.md)

- [Run 20 editable video recipes and the two-turn demo](../examples/agent-editing/README.md)
- [Agentic editing engineering and GTM roadmap](agentic-video-roadmap.md)
- [Revision-safe CLI edits](agent-edits.md)
- [FilmCraft inventory](filmcraft-parity.md)
- [Source markers and review notes](editor-markers.md)
- [Loudness inspection](audio-analysis.md)
- [Canvas motion controls](editor-canvas.md)
- [Video scopes](scopes.md)
- [FilmCraft editor reuse review](filmcraft-editor-reuse.md)
- [Feature audit](feature-parity.md)
- [Backend capabilities and internal scene format](render-backend-capabilities.md)
- [Native rendering milestones](native-rendering-roadmap.md)
- [Benchmark methods and results](benchmark-results.md)

## Start Here

- [Getting started](getting-started.md): install, build, validate, inspect, and
  preview the included JSON example.
- [Concepts](concepts.md): composition, frames, props, assets, layers, exports,
  preview, render, and batch jobs.
- [Tutorial: Build your first Kavio video](tutorial-first-video.md): create,
  validate, inspect, and preview a small composition.
- [Examples](examples.md): what each example contains and which command to run.
- [CLI reference](cli.md): command behavior, exit codes, JSON output, presets,
  and render options.

## Authoring

- [Template authoring](template-authoring.md): props, assets, layer naming,
  multi-aspect layout, and validation checklist.
- [Animation](animation.md): keyframes, easing, captions, layout-safe motion, and
  demo motion examples.
- [Kavio JSON schema](schema.md): document shape, layers, props, assets, audio,
  exports, and validation errors.
- [Builder SDK](builder.md): TypeScript helpers for generating canonical Kavio
  JSON.

## Preview And Rendering

- [Browser preview](preview.md): local preview server and browser runtime APIs.
- [Render pipeline](render-pipeline.md): end-to-end render flow, metadata,
  cleanup rules, and current format limits.
- [Rendering status](rendering.md): what is implemented now and what remains
  after initial opaque video export support.
- [React rendering](react.md): opt-in deterministic React components captured
  through the existing Playwright and FFmpeg pipeline.
- [MVP demo fixture](demo.md): the multi-row, multi-aspect demo fixture.
- [MCP server, skill, and agent tools](mcp.md): MCP setup, tools, resources,
  prompts, provider adapters, portable skill/plugin usage, and render safety notes.

## Reference

- [Package API overview](packages.md): what each workspace package owns.
- [API reference](api-reference.md): current TypeScript package exports and
  usage notes.
- [Troubleshooting](troubleshooting.md): common validation, preview, render, and
  package-manager issues.

## Project Notes

- [Browser renderer architecture](browser-renderer-architecture.md)
- [CI](ci.md)
- [Contributing docs and examples](contributing-docs.md)
- [Plan archive](plan/README.md)
- [Playwright dependency review](playwright-dependency-review.md)

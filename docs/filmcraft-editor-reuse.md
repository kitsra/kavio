# FilmCraft and the local Kavio editor

Reviewed [FilmCraft v0.8.0](https://github.com/storytold/filmcraft/tree/f03e21556d8e3a7155b91892d958debd5255d7af) at the same revision as [our existing text, color and font subset](../native/vendor/filmcraft/KAVIO-PATCHES.md). Its [workspace](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/Cargo.toml) declares MIT OR Apache-2.0 and Rust 1.95. This was a source review. No new upstream code or dependencies were imported or executed.

## Editing features to build in Kavio

1. **Join a split.** [Through edits](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/edit/src/through.rs) identify adjacent pieces of the same recording that continue in source time. In Kavio, compare recording identity and exact source boundaries before joining. Refuse gaps, overlaps and incompatible attributes. Keep a single undo snapshot. A deleted word creates a source gap even when the scenes touch on screen.
2. **Make ripple edits atomic.** [FilmCraft editing rules](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/edit/src/lib.rs) distinguish lift (leave a gap) from extract (close it). Introduce shared pure edit commands before adding independent tracks. Validate every track before changing any. For example, refuse a two-second ripple delete if music on another sync-locked track crosses the cut and would lose sync. Return the affected track and interval to the UI and MCP. Preserve the current project on failure.
3. **Map transcript decisions to the same commands.** FilmCraft's [transcript module](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/edit/src/transcript.rs) selects by word midpoint, clamps to clip edges and removes disjoint ranges right to left. Retain Kavio's existing word index and source clocks in speech.mjs. Test duplicated dialogue, partial words and repeated clips before changing current selection semantics. Show proposed filler cuts for review.
4. **Keep the graph editor on the core evaluator.** [Keyframe types](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/project/src/keyframe.rs) are useful references for outgoing interpolation and handles. Kavio's scene-local animations can restart at a split. Equal key arrays alone do not prove that a join preserves motion.

## Candidates for reviewed Rust reuse

| Candidate | Integration boundary | Acceptance check |
|---|---|---|
| [Audio DSP](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/audio-dsp/src/lib.rs) | No runtime dependencies in its manifest. Feed planar PCM into loudness and true-peak meters. Use recording offset estimation for an optional sync suggestion. Keep existing FFmpeg normalization. | Compare integrated loudness against FFmpeg on silence and calibrated signals. Test known positive and negative delays and unrelated recordings. Never shift originals automatically. |
| [Scopes](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/scopes/src/lib.rs) | Depends on filmcraft-color and serde. Sample a selected display RGB frame. Return compact histogram, parade or vectorscope bins to the editor and numeric summaries to MCP. | Check black, white, color bars and clipping. Bound analysis size and avoid adding any work to normal exports. Verify compatibility with the vendored color subset. |

Before importing either, review source and tests, preserve licenses and checksums, and verify offline builds against the existing dependency policy. Neither is included in the current renderer.

## Keep the existing application boundary

The [egui application](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/ui-egui/Cargo.toml) pulls in the desktop engine and UI stack. The [edit crate](https://github.com/storytold/filmcraft/blob/f03e21556d8e3a7155b91892d958debd5255d7af/crates/edit/Cargo.toml) expects FilmCraft sequences and time types. Importing either would require a second project model. Keep the offline HTML editor, reversible source ranges, Kavio JSON and shared evaluator. A future interchange adapter can convert rational times at its boundary. The GPU compositor also needs separate color and transfer benchmarks before adoption.

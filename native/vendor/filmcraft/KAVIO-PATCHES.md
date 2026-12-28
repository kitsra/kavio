# Vendored Filmcraft text/color subset

Source: storytold/filmcraft v0.8.0, commit f03e21556d8e3a7155b91892d958debd5255d7af.
Original checksums are recorded in UPSTREAM-FILES.json. Applicable upstream
licenses, attribution, and bundled-font notices are retained.

Local changes:
- Made the text/color manifests standalone; no editor, codecs, UI, or media crates.
- Removed upstream dev-dependencies from these package manifests.
- Disabled the optional craft-fonts build script (`build = false`) and replaced
  its generated optional font list with an empty static list. The seven upstream
  bundled fonts remain available. No upstream build script is run.

The Rust dependency lock and source preparation enforce the repository's age
policy before an offline build. Updating this subset requires reviewing both
upstream changes and the dependency lock; do not follow a moving Git branch.

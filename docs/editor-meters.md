# Editor audio meters

The local editor can enable program meters explicitly for the selected audio-bearing source. It displays source and post-pan program left/right levels, peak holds, and an accessible clipping status. Peak holds reset on program-source changes or with **Reset peaks**.

Meters are opt-in because they create a local Web Audio graph after a user gesture. The graph inserts explicit stereo upmix, split/analyse/merge stages inline before and after the equal-power pan node, preserving mono content in both audible output and L/R meters without duplicate playback. Browser autoplay or Web Audio policy can still prevent metering until a user starts playback. File-origin media is deliberately left on the native media route because browsers can make it silent when routed through Web Audio; the editor reports that meter limitation instead of changing playback.

These are preview diagnostics only. They do not alter project JSON, export gain, pan, loudness normalization, or source-monitor solo behavior.

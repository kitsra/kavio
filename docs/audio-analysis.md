# Audio loudness analysis

`inspectAudioLoudness()` measures a local regular file with FFmpeg's EBU R128
`loudnorm` filter. It returns integrated loudness, loudness range, true peak,
duration, silence status, and binary diagnostics. Analysis is bounded to 2 GiB
and two minutes. It accepts common local audio containers only, disables remote
protocols, does not alter source media, and honors cancellation.

Silence requires a true peak of `-inf`. A short or very quiet signal can have a finite peak while its integrated loudness falls below the measurement gate. In that case the result has `integratedLufs: null` and `silent: false`.

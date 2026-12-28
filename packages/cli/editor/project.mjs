import { parseProgramTimecode, formatProgramTimecode, locateProgramFrame } from "@kitsra/kavio-render/editor";
import { measureVideoScopes } from "@kitsra/kavio-render";
import { focusAt, validateFraming } from "@kitsra/kavio-render/editor/framing";
import { evaluateKeyframes } from "@kitsra/kavio-core";
import { removeWords, reviewWordCuts } from "@kitsra/kavio-render/editor/word-cuts";
import { sliceScene, checkAudioBudget, sceneRange, trimByFrames, previewRollEdit, sceneCuts, editRange } from "@kitsra/kavio-render/editor/trim";
export * from "@kitsra/kavio-render/editor/project";
import { motionKit } from "./motion.mjs";
import { captionPreviewSource } from "./speech.mjs";
import { readFile } from "node:fs/promises";

export async function reviewHtml(project, mediaUrls = [], proxyIndices = []) {
  const template = await readFile(new URL("timeline.html", import.meta.url), "utf8");
  const ui = await readFile(new URL("motion-ui.js", import.meta.url), "utf8");
  const mediaBin = await readFile(new URL("media-bin.js", import.meta.url), "utf8");
  const trimMonitor = await readFile(new URL("trim-monitor.js", import.meta.url), "utf8");
  const shuttle = await readFile(new URL("shuttle.js", import.meta.url), "utf8");
  const audioLanes = await readFile(new URL("audio-lanes.js", import.meta.url), "utf8");
  const framingUi = await readFile(new URL("framing-ui.js", import.meta.url), "utf8");
  const waveZoom = await readFile(new URL("wave-zoom.js", import.meta.url), "utf8");
  const liveScopes = await readFile(new URL("live-scopes.js", import.meta.url), "utf8");
  return template
    .replace("/*MOTION_UI*/", () => ui)
    .replace("/*MEDIA_BIN*/", () => mediaBin)
    .replace("/*TRIM_MONITOR*/", () => trimMonitor)
    .replace("/*SHUTTLE*/", () => [formatProgramTimecode, parseProgramTimecode, locateProgramFrame, shuttle].join("\n"))
    .replace("/*AUDIO_LANES*/", () => audioLanes)
    .replace("/*FRAMING_UI*/", () => framingUi)
    .replace("/*WAVE_ZOOM*/", () => waveZoom)
    .replace("/*LIVE_SCOPES*/", () => "const sampleProgramScopes = " + measureVideoScopes.toString() + ";\n" + liveScopes)
    .replace("/*MOTION_KIT*/", () => validateFraming.toString() + "\n" + focusAt.toString() + "\n" + evaluateKeyframes.toString() + "\n" + sliceScene.toString() + "\n" + checkAudioBudget.toString() + "\n" + removeWords.toString() + "\n" + reviewWordCuts.toString() + "\n" + motionKit.toString() + "\n" + sceneRange.toString() + "\n" + trimByFrames.toString() + "\n" + previewRollEdit.toString() + "\n" + sceneCuts.toString() + "\n" + editRange.toString() + "\n" + captionPreviewSource())
    .replace("/*PROXY_INDICES*/", () => JSON.stringify(proxyIndices).replaceAll("<", "\\u003c"))
    .replace("/*REVIEW_MEDIA*/", () => JSON.stringify(mediaUrls).replaceAll("<", "\\u003c"))
    .replace("/*PROJECT*/", () => JSON.stringify(project).replaceAll("<", "\\u003c"));
}

import { independentTracks } from "./audio-clips.mjs";
import { masterSoundtrack, measureMix, mixSettings } from "./mix.mjs";
import { createHash } from "node:crypto";
import { checksum, sourceDigest } from "./identity.mjs";
import { constants } from "node:fs";
import { copyFile, link, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { markUsed, withCacheLock } from "./cache.mjs";
import { indexWords } from "./speech.mjs";
import { createBrowserSession, getDirectRenderSupport, renderComposition } from "@kitsra/kavio-render";
import { buildPanFilter, buildVolumeEnvelopeFilter } from "@kitsra/kavio-ffmpeg";
import { composition, execute, probe, validateProject } from "./project.mjs";

// A local build can change without a package version bump. Include the compiled
// renderer modules, not just the entry points that re-export them.
async function rendererFingerprint() {
  const resolve = createRequire(import.meta.resolve("@kitsra/kavio-render")).resolve;
  const versions = [
    (await execute("ffmpeg", ["-version"])).split("\n")[0],
    await checksum(new URL(import.meta.url)),
  ];
  for (const pkg of ["render", "core", "schema", "browser-renderer", "ffmpeg", "render-worker"]) {
    const dir = dirname(resolve("@kitsra/kavio-" + pkg));
    for (const name of (await readdir(dir)).sort()) {
      if (name.endsWith(".js") && name !== "self-check.js") versions.push(await checksum(join(dir, name)));
    }
  }
  return versions;
}

export function cacheKey(sourceHash, doc, renderer) {
  // IDs and absolute output positions are intentionally absent from a single-scene document.
  return createHash("sha256")
    .update(JSON.stringify([1, sourceHash, doc, renderer]))
    .digest("hex");
}

async function reusable(folder) {
  try {
    const saved = JSON.parse(await readFile(join(folder, "checksums.json"), "utf8"));
    return (
      saved?.video === (await checksum(join(folder, "video.mp4"))) &&
      saved.audio === (await checksum(join(folder, "audio.wav"))) && saved.audio
    );
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }
}

async function encode(doc, source, hasAudio, stage, driver, encoder, renderMode) {
  const { fps, durationFrames } = doc.composition;
  const start = doc.layers[0].offsetFrames / fps;
  // Render the actual Kavio overlay. Keep PCM until the final mux to avoid AAC priming at every join.
  const result = await renderComposition(
    { ...doc, audio: [] },
    {
      driver,
      renderMode,
      encoder,
      preset: "cut",
      outDir: stage,
      outputName: "video.mp4",
    }
  );
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  const video = await probe(result.outputPath);
  if (video.frames !== durationFrames)
    throw new Error("Scene frame count mismatch: " + video.frames + " vs " + durationFrames);
  const input = hasAudio
    ? ["-ss", String(start), "-i", source, "-map", "0:a:0"]
    : ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"];
  // One independently rendered scene has at most one source audio track.
  // Keep the PCM extraction in lockstep with canonical static gain and local
  // automation; otherwise audio-only edits could reuse stale PCM.
  const track = doc.audio[0];
  const filters = ["aresample=48000:async=1:first_pts=0"];
  if (track?.volume !== undefined && track.volume !== 1)
    filters.push("volume=" + track.volume.toFixed(9));
  if (track?.volumeEnvelope !== undefined)
    filters.push(buildVolumeEnvelopeFilter(track.volumeEnvelope, fps, durationFrames));
  if (track?.pan) filters.push(buildPanFilter(track.pan));
  filters.push("apad", "atrim=end_sample=" + Math.round((durationFrames * 48000) / fps));
  await execute("ffmpeg", [
    "-nostdin",
    "-v",
    "error",
    ...input,
    "-vn",
    "-ac",
    "2",
    "-af",
    filters.join(","),
    join(stage, "audio.wav"),
  ]);
  const audio = await checksum(join(stage, "audio.wav"));
  await writeFile(join(stage, "checksums.json"), JSON.stringify({ video: await checksum(result.outputPath), audio }));
  return audio;
}

// The final soundtrack depends on ordered PCM bytes and exact join times.
// Caption edits change visual cache keys and can still reuse the AAC encode.
async function soundtrack(cache, lists, keys, version, refresh, settings, overlay) {
  const identity = createHash("sha256").update(JSON.stringify([
    ...(overlay ? ["independent-v1", overlay.identity] : []),
    ...(settings ? ["master-1", settings] : ["aac-192k-v1"]), version, keys.map(({ audio, seconds }) => [audio, seconds.toFixed(9)])
  ])).digest("hex");
  const prefix = "mix-" + identity + "-";
  if (!refresh) {
    for (const entry of await readdir(cache, { withFileTypes:true })) {
      if (!entry.isFile() || !entry.name.startsWith(prefix)) continue;
      const digest = entry.name.slice(prefix.length);
      if (!/^[0-9a-f]{64}\.m4a$/.test(digest)) continue;
      const path = join(cache, entry.name);
      if ((await checksum(path)) + ".m4a" === digest) {
        await markUsed(path);
        return { path, reused:true };
      }
    }
  }
  const stage = join(lists, "soundtrack.m4a");
  if (settings || overlay) await masterSoundtrack(lists, keys, stage, settings ?? {}, overlay);
  else await execute("ffmpeg", ["-nostdin", "-v", "error", "-f", "concat", "-safe", "0",
    "-i", join(lists, "audio.wav.txt"), "-map", "0:a", "-c:a", "aac", "-b:a", "192k", stage]);
  const path = join(cache, prefix + await checksum(stage) + ".m4a");
  await rename(stage, path);
  return { path, reused:false };
}

export async function renderEdit(
  project,
  source,
  cache,
  out,
  refresh = false,
  reuseBrowser = true,
  encoder = "software",
  mix,
  sceneRenderer = "auto",
  expectedSourceDigest
) {
  if (!["auto", "browser-overlay"].includes(sceneRenderer))
    throw new Error("Expected --scene-renderer auto or browser-overlay.");
  const settings = mixSettings(mix);
  if (!["software", "videotoolbox"].includes(encoder))
    throw new Error("Expected --encoder software or videotoolbox.");
  const paths = Array.isArray(source) ? [...source] : [source];
  const pinned = expectedSourceDigest !== undefined;
  if (pinned) {
    if (typeof expectedSourceDigest !== "string" || !/^[a-f0-9]{64}$/.test(expectedSourceDigest))
      throw Object.assign(new Error("Expected the source digest from edit-identity."), { code: "INVALID_EDIT" });
    project = structuredClone(project);
  }
  validateProject(project);
  if (paths.length !== (project.sources ?? [project]).length)
    throw new Error("Provide one media path per project source in source order.");
  const scratch = pinned ? await mkdtemp(join(dirname(out), ".kavio-sources-")) : undefined;
  try {
    const hashes = new Map();
    if (scratch) {
      // Hash the private copies that every decoder will open, including
      // independent audio. Never link back to a mutable source inode.
      const copies = new Map();
      for (const [i,path] of paths.entries()) {
        if (!copies.has(path)) {
          const copy = join(scratch, i + extname(path));
          await copyFile(path, copy, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
          hashes.set(copy, await checksum(copy));
          copies.set(path, copy);
        }
        paths[i] = copies.get(path);
      }
      if (sourceDigest(paths.map(path => hashes.get(path))) !== expectedSourceDigest)
        throw Object.assign(new Error("Recording bytes or order changed. Review the sources again."), { code: "SOURCE_MISMATCH" });
    }
    return await withCacheLock(cache, async () => {
      const session = reuseBrowser ? createBrowserSession() : undefined;
      try {
        return await renderLocked(project, paths, cache, out, refresh, session?.driver, encoder,
          settings, sceneRenderer, hashes, pinned);
      } finally {
        await session?.close();
      }
    });
  } finally {
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
}

async function renderLocked(project, paths, cache, out, refresh, driver, encoder, settings, sceneRenderer, hashes, pinned) {
  const sources = project.sources ?? [project];
  const transcript = indexWords(project.words);
  for (const [i, item] of sources.entries()) {
    const info = await probe(paths[i]);
    if (Math.abs(info.duration - item.duration) > 0.05 || info.audio !== item.audio)
      throw new Error("Source metadata changed. Recreate the edit project: " + paths[i]);
    if (!hashes.has(paths[i])) hashes.set(paths[i], await checksum(paths[i]));
  }
  const renderer = [...(await rendererFingerprint()), encoder];

  // Independent tracks are mixed once on the program clock. Excluding them
  // from per-scene composition keeps them continuous over cuts and prevents
  // a gain adjustment from invalidating unrelated picture and source PCM.
  const { audioClips, ...picture } = project;
  const tracks = independentTracks(project, paths);
  const overlay = tracks.length ? {
    tracks, fps: project.fps,
    identity: [project.fps, tracks.map(({asset,track})=>[hashes.get(asset.src),track]),
      await checksum(new URL("./mix.mjs", import.meta.url)), await checksum(new URL("./audio-clips.mjs", import.meta.url)),
      await checksum(new URL(import.meta.resolve("@kitsra/kavio-ffmpeg")))]
  } : undefined;
  const summary = { sourceDigest: sourceDigest(paths.map(path => hashes.get(path))), rendered: [], reused: [], backends: { "ffmpeg-direct": 0, "browser-overlay": 0 }, output: out };
  const keys = [];
  let frames = 0;
  for (const scene of project.scenes) {
    const index = scene.sourceIndex ?? 0;
    const source = paths[index];
    const sourceHash = hashes.get(source);
    const doc = composition(picture, paths, [scene], transcript);
    // Resolve each scene independently. A configured experimental native binary
    // must not change the renderer or reuse an unrelated cached picture.
    const mode = sceneRenderer === "auto" && doc.layers.every(layer => layer.type === "video") &&
      getDirectRenderSupport(doc).ok ? "ffmpeg-direct" : "browser-overlay";
    summary.backends[mode]++;
    // Temporary snapshot names must not defeat warm reuse. Separate pinned
    // scene entries from those made with live source paths.
    const keyDoc = pinned ? structuredClone(doc) : doc;
    if (pinned) for (const asset of Object.values(keyDoc.assets))
      if (asset.src === source) asset.src = "snapshot" + extname(source);
    const key = cacheKey(sourceHash, keyDoc, [...renderer, mode, ...(pinned ? ["snapshot-v1"] : [])]);
    const folder = join(cache, key);
    let audio = !refresh && await reusable(folder);
    if (audio) summary.reused.push(scene.id);
    else {
      const stage = await mkdtemp(join(cache, "work-"));
      try {
        audio = await encode(doc, source, sources[index].audio, stage, driver, encoder, mode);
        // Only replace an existing entry after its replacement is complete.
        await rm(folder, { recursive: true, force: true });
        await rename(stage, folder);
        summary.rendered.push(scene.id);
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    }
    await markUsed(folder);
    frames += doc.composition.durationFrames;
    keys.push({ key, audio, seconds: doc.composition.durationFrames / project.fps });
  }
  const temp = await mkdtemp(join(dirname(out), ".kavio-output-"));
  const lists = await mkdtemp(join(cache, "join-"));
  try {
    const args = [];
    for (const file of ["video.mp4", "audio.wav"]) {
      const list = join(lists, file + ".txt");
      await writeFile(
        list,
        keys
          .map(
            ({ key, seconds }) => "file '../" + key + "/" + file + "'\nduration " + seconds.toFixed(9) + "\n"
          )
          .join("")
      );
      if (file === "audio.wav" && (settings || overlay || frames >= 15 * project.fps)) {
        const mix = await soundtrack(cache, lists, keys, renderer[0], refresh, settings, overlay);
        args.push("-i", mix.path);
        summary.soundtrackReused = mix.reused;
      } else args.push("-f", "concat", "-safe", "0", "-i", list);
    }
    const output = join(temp, "cut.mp4");
    await execute("ffmpeg", [
      "-nostdin",
      "-v",
      "error",
      ...args,
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-c:v",
      "copy",
      "-c:a",
      ...(summary.soundtrackReused === undefined ? ["aac", "-b:a", "192k"] : ["copy"]),
      // The concat demuxer can carry the cached MP4's nonzero first video
      // timestamp. Anchor both clocks to the first picture, preserving DTS order.
      "-bsf:v", "setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS",
      "-movflags",
      "+faststart",
      output,
    ]);
    const media = await probe(output);
    if (
      media.frames !== frames ||
      !media.audio ||
      !Number.isFinite(media.audioDuration) ||
      Math.max(
        Math.abs(media.duration - frames / project.fps),
        Math.abs(media.audioDuration - frames / project.fps)
      ) >
        0.025 + 1 / project.fps
    )
      throw new Error("Export failed frame count or audio sync verification.");
    if (settings) summary.mix = await measureMix(output, settings);
    const sha256 = await checksum(output);
    await link(output, out);
    return { ...summary, frames, sha256 };
  } finally {
    await rm(temp, { recursive: true, force: true });
    await rm(lists, { recursive: true, force: true });
  }
}

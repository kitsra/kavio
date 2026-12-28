import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectCompositionResourceLimitInputs, collectResourceLimitViolations } from "@kitsra/kavio-core";
import { assembleRenderCommand } from "@kitsra/kavio-render";
import { validateComposition } from "@kitsra/kavio-schema";
import { composition, execute, probe, reviewHtml, roughCut, validateProject } from "../editor/project.mjs";
import { cacheKey } from "../editor/incremental.mjs";
import { runCli } from "./helpers/run-cli.mjs";

const project = {
  version: 1,
  duration: 3,
  width: 640,
  height: 360,
  fps: 30,
  source: "talk.mp4",
  audio: true,
  words: [
    { word: "Hello", start: 0.1, end: 0.5 },
    { word: "world", start: 2, end: 2.8 },
  ],
  scenes: [
    { id: "one", start: 0, end: 1 },
    { id: "two", start: 2, end: 3 },
  ],
};

test("energy detection protects speech, loud non-speech, and a completely silent take", () => {
  const settings = { minSilence: 0.5, padding: 0.1, removeWords: [], fps: 30 };
  const peaks = [...Array(50).fill(0.8), ...Array(50).fill(0), ...Array(50).fill(0.3)];
  const cut = (words) => roughCut(words, 3, peaks, settings).map((s) => [s.start, s.end]);
  assert.deepEqual(cut([]), [
    [0, 1.1],
    [1.9, 3],
  ]);
  assert.deepEqual(cut([{ word: "quiet", start: 1.2, end: 1.8 }]), [[0, 3]]);
  assert.equal(roughCut([], 3, Array(150).fill(0), settings)[0].end, 3);
  assert.deepEqual(cut(project.words), [
    [0, 1.1],
    [1.9, 3],
  ]);
});

test("Kavio document uses separately typed audio, retimes words and preserves reordered source offsets", () => {
  const doc = composition(project, project.source, [...project.scenes].reverse());
  assert.equal(doc.composition.durationFrames, 60);
  assert.equal(doc.layers[0].offsetFrames, 60);
  assert.equal(doc.assets[doc.audio[0].asset].type, "audio");
  assert.deepEqual(
    doc.layers.at(-1).source.cues.map((c) => c.text),
    ["world", "Hello"]
  );
  assert.equal(doc.layers.at(-1).source.cues[1].startFrame, 33);
});

test("removing the only word preserves the material on either side", () => {
  const cut = (start, end) => roughCut([{ word: "um", start, end }], 3, [], {
    fps: 30, minSilence: 0, padding: 0, removeWords: [0],
  });
  assert.deepEqual(cut(1, 1.5).map((s) => [s.start, s.end]), [[0, 1], [1.5, 3]]);
  assert.deepEqual(cut(0, 3), []);
});

test("33 reordered cuts share two assets and retain independent audio and video seeks", () => {
  const scenes = Array.from({ length: 33 }, (_, i) => ({
    id: String(i), start: (2 * i) / 30, end: (2 * i + 1) / 30,
  })).reverse();
  const doc = composition({ ...project, words: [], scenes }, project.source);
  assert.equal(Object.keys(doc.assets).length, 2);
  assert.deepEqual(collectResourceLimitViolations(collectCompositionResourceLimitInputs(doc)), []);
  assert.equal(doc.composition.durationFrames, 33);
  for (const [i, layer] of doc.layers.entries()) {
    assert.equal(layer.offsetFrames, 64 - 2 * i);
    assert.equal(doc.audio[i].offsetFrames, layer.offsetFrames);
    assert.equal(doc.audio[i].startFrame, i);
  }
  const args = assembleRenderCommand({ view: doc, preset: doc.exports[0] });
  const seeks = args.flatMap((arg, i) => arg === "-ss" ? [Math.round(Number(args[i + 1]) * 30)] : []);
  const offsets = doc.layers.map((layer) => layer.offsetFrames).filter(Boolean);
  assert.deepEqual(seeks, [...offsets, ...offsets]);
  doc.layers[0].offsetFrames = -1;
  assert.equal(validateComposition(doc).ok, false);
});

test("cache tracks visible scene inputs independently of ordering and ID", () => {
  const key = (p, scene, hash = "bytes") => cacheKey(hash, composition(p, p.source, [scene]), "engine");
  const [a, b] = project.scenes;
  const changed = { ...project, words: [{ ...project.words[0], word: "Hola" }, project.words[1]] };
  assert.notEqual(key(project, a), key(changed, a));
  assert.equal(key(project, b), key(changed, b));
  assert.equal(key(project, a), key(project, { ...a, id: "other" }));
  assert.notEqual(key(project, a), key(project, a, "new source"));
  assert.notEqual(key(project, a), key(project, { ...a, end: 0.8 }));
});

test("malformed ranges and duplicate IDs cannot enter the renderer", () => {
  assert.throws(() => validateProject({ ...project, scenes: [project.scenes[0], project.scenes[0]] }));
  assert.throws(() => validateProject({ ...project, scenes: [{ id: "a", start: 0, end: 4 }] }));
  assert.throws(() => validateProject({ ...project, fps: 0 }));
});

test("review page embeds transcript as inert JSON, including replacement tokens", async () => {
  const html = await reviewHtml({
    ...project,
    words: [{ word: "</script><script>bad$&", start: 0, end: 1 }],
  });
  assert.ok(!html.includes("</script><script>bad"));
  assert.ok(html.includes("bad$&"));
});

test("edit CLI rejects incompatible flags without starting speech recognition", async () => {
  const result = await runCli([
    "--json",
    "edit",
    "package.json",
    "--words",
    "w.json",
    "--no-speech",
    "--out",
    "unused-session",
  ]);
  assert.equal(result.status, 1);
  assert.match(JSON.parse(result.stdout).errors[0].message, /Choose --words/);
});

test(
  "media round trip, cache repair, revision and export guards",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "kavio edit "));
    t.after(() => rm(root, { recursive: true, force: true }));
    async function cli(...args) {
      const result = await runCli(args, { cwd: root });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }
    await execute("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=320x180:r=24:d=3",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=340:duration=3",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      join(root, "take.mp4"),
    ]);
    await writeFile(join(root, "words.json"), JSON.stringify(project.words));
    await cli("edit", "take.mp4", "--out", "project", "--words", "words.json");
    const folder = join(root, "project");
    const edit = JSON.parse(await readFile(join(folder, "edit.json"), "utf8"));
    edit.scenes = structuredClone(project.scenes);
    const render = async (name) => {
      await writeFile(join(folder, "revision.json"), JSON.stringify(edit));
      return cli("edit-render", "project/revision.json", "--out", name + ".mp4");
    };
    assert.equal((await render("a")).rendered.length, 2);
    edit.scenes.reverse();
    assert.equal((await render("b")).reused.length, 2);
    const cache = join(folder, ".kavio-scenes");
    await writeFile(join(cache, (await readdir(cache))[0], "video.mp4"), "broken");
    assert.equal((await render("c")).rendered.length, 1);
    edit.words[0].word = "Changed";
    assert.deepEqual((await render("d")).reused, ["two"]);
    const output = await probe(join(root, "d.mp4"));
    assert.equal(output.frames, 60);
    assert.ok(Math.abs(output.audioDuration - 2) < 0.03);
    assert.equal(
      (await runCli(["edit-render", "project/edit.json", "--out", "a.mp4"], { cwd: root })).status,
      1
    );
  }
);

test("multi-source trim, captions, audio and reordering use local media clocks", () => {
  const multi = {
    ...project,
    version: 2,
    duration: 6,
    sources: [
      { source: "a.mp4", duration: 3, audio: true, offset: 0 },
      { source: "b.mp4", duration: 3, audio: false, offset: 3 },
    ],
    words: [project.words[0], { word: "second", start: 4.2, end: 4.5 }],
    scenes: [
      { id: "b", sourceIndex: 1, start: 4, end: 5 },
      { id: "a", sourceIndex: 0, start: 0, end: 1 },
    ],
  };
  validateProject(multi);
  const doc = composition(multi, ["a.mp4", "b.mp4"]);
  assert.equal(doc.assets.clip0.src, "b.mp4");
  assert.equal(doc.layers[0].offsetFrames, 30);
  assert.equal(doc.layers[1].offsetFrames, 0);
  assert.equal(doc.audio.length, 1);
  assert.equal(doc.audio[0].startFrame, 30);
  assert.deepEqual(
    doc.layers.at(-1).source.cues.map((c) => [c.text, c.startFrame]),
    [
      ["second", 6],
      ["Hello", 33],
    ]
  );
  assert.throws(() => validateProject({ ...multi, scenes: [{ ...multi.scenes[0], start: 2 }] }), /range/);
  assert.throws(
    () => validateProject({ ...multi, scenes: [{ ...multi.scenes[0], sourceIndex: 10 }] }),
    /range/
  );
});

test(
  "two CLI writers share a mixed-source cache, then prune it explicitly",
  {
    skip: process.env.KAVIO_EDITOR_E2E !== "1",
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "kavio mixed "));
    t.after(() => rm(root, { recursive: true, force: true }));
    const cli = async (...args) => {
      const result = await runCli(args, { cwd: root });
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    };
    for (const [file, size, rate] of [
      ["wide", "320x180", 24],
      ["tall", "180x320", 30],
    ]) {
      const audio =
        file === "wide" ? ["-f", "lavfi", "-i", "sine=frequency=340:duration=1", "-c:a", "aac"] : [];
      await execute("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=" + size + ":r=" + rate + ":d=1",
        ...audio,
        "-c:v",
        "libx264",
        join(root, file + ".mp4"),
      ]);
      await writeFile(join(root, file + ".json"), JSON.stringify([{ word: file, start: 0.1, end: 0.7 }]));
    }
    await cli("edit", "wide.mp4", "tall.mp4", "--out", "cut", "--words", "wide.json", "--words", "tall.json");
    const file = "cut/edit.json";
    const edit = JSON.parse(await readFile(join(root, file), "utf8"));
    assert.equal(edit.version, 2);
    assert.equal(edit.words[1].start, 1.1);
    const runs = await Promise.all(
      ["a", "b"].map((name) => cli("edit-render", file, "--out", name + ".mp4"))
    );
    assert.deepEqual(runs.map((r) => r.rendered.length).sort(), [0, 2]);
    assert.deepEqual(await readFile(join(root, "a.mp4")), await readFile(join(root, "b.mp4")));
    const output = await probe(join(root, "b.mp4"));
    assert.equal(output.frames, 60);
    assert.ok(Math.abs(output.audioDuration - 2) < 0.03);
    const report = await cli("edit-cache", file, "--max-mb", "0");
    assert.equal(report.selected, 2);
    assert.equal(report.removed, 0);
    assert.equal((await cli("edit-cache", file, "--max-mb", "0", "--apply")).removed, 2);
    assert.equal((await cli("edit-cache", file)).entries, 0);
  }
);

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectEdit, planEdits, auditComposition, composition } from "@kitsra/kavio-render/editor";
import { reviewHtml } from "../editor/project.mjs";
import { runCli } from "./helpers/run-cli.mjs";

const project = { version: 1, duration: 2, width: 360, height: 640, fps: 30, audio: false, source: "talk.webm",
  scenes: [{ id: "opening", start: 0, end: 2 }],
  words: ["María", "Nguyen", "won", "12,345", "votes"].map((word,i) => ({ word, start: i*0.4, end: (i+1)*0.4 })) };
const baseRevision = inspectEdit(project).revision;
const brand = { fontFamily: "sans-serif", captionScale: 1.6, captionColor: "#ffffff", highlightColor: "#00ff88",
  lowerColor: "#ffdddd", lowerBackground: "#221144" };
const lower = { op: "add_lower_third", id: "opening", frame: 3, durationFrames: 45, text: "María Nguyen" };
const request = { baseRevision, operations: [{ op: "set_brand", brand }, lower] };

test("brand and lower third share a revision and preserve precise word timing and text", () => {
  const { project: next, document, summary } = planEdits(project, request);
  assert.equal(summary.diff.brandChanged, true);
  assert.deepEqual(summary.diff.motionChanged, ["opening"]);
  assert.deepEqual(summary.estimatedInvalidatedScenes, ["opening"]);
  assert.equal(JSON.stringify(summary).includes("María"), false);
  assert.equal(project.brand, undefined);
  const [, panel, name, captions] = document.layers;
  assert.equal(panel.fill, brand.lowerBackground);
  assert.equal(name.style.color, brand.lowerColor);
  assert.deepEqual([name.startFrame, name.durationFrames], [3,45]);
  assert.equal(captions.style.highlight.color, brand.highlightColor);
  assert.equal(captions.style.fontSize, 30);
  assert.ok(captions.source.cues.length > 1);
  assert.deepEqual(captions.source.cues.flatMap(c => c.words),
    project.words.map(({ word }, i) => ({ text: word, startFrame: i*12, endFrame: (i+1)*12 })));
  const reset = planEdits(next, { baseRevision: summary.revision, operations: [{ op: "set_brand", brand: null }] });
  assert.equal(reset.project.brand, undefined);
  assert.equal(reset.project.scenes[0].motion[0].color, brand.lowerColor);
  for (const invalid of [{ ...brand, captionScale: 5 }, { ...brand, fontFamily: "url(example)" },
    { ...brand, lowerBackground: "transparent" }, { ...brand, extra: true }])
    assert.throws(() => planEdits(project, { baseRevision, operations: [{ op: "set_brand", brand: invalid }] }),
      { code: "INVALID_EDIT" });
  assert.throws(() => planEdits(project, { baseRevision, operations: [{ ...lower, frame: 40 }] }), { code: "INVALID_EDIT" });
});

test("portrait caption and lower-third typography agree across browser, measured audit and real export",
  { skip: process.env.KAVIO_EDITOR_E2E !== "1" }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), "kavio-brand-"));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    const file = join(cwd, "talk.webm");
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=360x640:r=30:d=2", "-c:v", "libvpx", file]);
    const next = planEdits(project, request).project;
    await writeFile(join(cwd, "edit.json"), JSON.stringify(next));
    const doc = composition(next, [file]);
    const audit = await auditComposition(doc, { frames: [0,12,24,36,48,59], inset: 5 });
    assert.deepEqual(audit.issues, []);
    const html = join(cwd, "review.html");
    await writeFile(html, await reviewHtml(next));
    const { chromium } = createRequire(import.meta.resolve("@kitsra/kavio-render"))("playwright");
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.goto(pathToFileURL(html).href);
    await page.locator("#source").evaluate(v => { v.currentTime = 0.81; });
    await page.waitForFunction(() => document.querySelector("#liveCaptions").textContent.includes("won"), null, {timeout: 3000});
    assert.equal(await page.locator("#liveCaptions").textContent(), doc.layers.at(-1).source.cues.find(c => c.startFrame <= 24 && c.endFrame > 24).text);
    assert.equal(await page.locator(".motion-layer").first().evaluate(n => n.style.backgroundColor), "rgb(34, 17, 68)");
    const result = await runCli(["edit-render", "edit.json", "--out", "branded.mp4", "--json"], { cwd });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).frames, 60);
  });

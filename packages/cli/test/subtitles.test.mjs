import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runCli } from "./helpers/run-cli.mjs";

test("local subtitle conversion creates inline sources and refuses overwrites", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-subtitles-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = name => join(dir,name);
  const original = "1\n00:00:00,500 --> 00:00:01,500\nFáilte\nÉire\n";
  await writeFile(file("input.srt"), original);
  async function convert(source, dest) {
    const result = await runCli(["--json","subtitles",file(source),"--fps","30","--out",file(dest)]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(JSON.parse(result.stdout).cueCount, 1);
  }
  await convert("input.srt", "inline.json");
  const inline = JSON.parse(await readFile(file("inline.json"),"utf8"));
  assert.deepEqual(inline, { kind:"inline", cues:[{ startFrame:15,endFrame:45,text:"Fáilte\nÉire" }] });
  await convert("inline.json", "output.ass");
  await convert("output.ass", "output.vtt");
  await convert("output.vtt", "again.json");
  assert.deepEqual(JSON.parse(await readFile(file("again.json"),"utf8")),inline);
  const conflict = await runCli(["subtitles",file("inline.json"),"--out",file("input.srt"),"--fps","30","--json"]);
  assert.notEqual(conflict.status,0);
  assert.equal(await readFile(file("input.srt"),"utf8"),original);
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRenderHarnessServer } from "../dist/index.js";

test("the render harness supports bounded video byte seeks and rejects a replaced file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-ranges-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const src = join(dir, "clip.webm");
  await writeFile(src, "abcdefghij");
  const server = await createRenderHarnessServer({ composition: { version: "0.1",
    composition: { width: 96, height: 64, fps: 30, durationFrames: 1 },
    assets: { clip: { type: "video", src } }, layers: [], exports: [] } });
  t.after(() => server.close());
  const file = server.url + "assets/clip";
  const head = await fetch(file, { method: "HEAD" });
  assert.equal(head.headers.get("accept-ranges"), "bytes");
  assert.equal(head.headers.get("content-length"), "10");
  assert.equal(await head.text(), "");
  for (const [range, text, span] of [["2-5", "cdef", "2-5"], ["7-", "hij", "7-9"], ["-2", "ij", "8-9"]]) {
    const response = await fetch(file, { headers: { range: "bytes=" + range } });
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), "bytes " + span + "/10");
    assert.equal(await response.text(), text);
  }
  for (const range of ["10-", "3-1", "0-2,4-6", "-0"]) {
    const response = await fetch(file, { headers: { range: "bytes=" + range } });
    assert.equal(response.status, 416);
    assert.equal(response.headers.get("content-range"), "bytes */10");
  }
  await rename(src, src + ".old");
  await writeFile(src, "replacement");
  assert.equal((await fetch(file)).status, 404);
});

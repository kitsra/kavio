import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderBatch } from "@kitsra/kavio-render";
import { createReactBrowserSession, useCurrentFrame } from "../dist/index.js";

test("two React exports share a browser and isolate their page contexts", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "kavio-react-pool-"));
  function Frame() {
    return createElement("main", null, String(useCurrentFrame()));
  }
  const session = createReactBrowserSession({ component: Frame, props: {} });
  try {
    const document = { version: "0.1", composition: { width: 160, height: 90, fps: 30, durationFrames: 3 },
      assets: {}, layers: [], exports: ["first", "second"].map(name => ({ name, format: "mp4", width: 160, height: 90 })) };
    const jobs = await renderBatch({ template: document, rows: [{ id: "check", props: {} }] }, { driver: session.driver, outDir, captureParallelism: 1 });
    assert.equal(jobs.length, 2);
    for (const { result } of jobs) assert.ok(result.ok, JSON.stringify(result));
    assert.deepEqual(jobs.map(j => j.result.timings.browserLaunches), [1, 0]);
    assert.ok(session.chromiumVersion);
  } finally {
    await session.close();
    await rm(outDir, { recursive: true, force: true });
  }
});

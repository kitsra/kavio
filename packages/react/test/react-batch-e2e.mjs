import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { renderReactBatch, useCurrentFrame } from "../dist/index.js";

const document = {
  version: "0.1",
  composition: { width: 160, height: 90, fps: 30, durationFrames: 2 },
  assets: {}, layers: [],
  exports: [{ name: "batch", format: "mp4", width: 160, height: 90 }]
};

function Frame() {
  return createElement("main", null, String(useCurrentFrame()));
}

function Solid({ color }) {
  return createElement("main", { style: { width: "100vw", height: "100vh", background: color } });
}

test("bounded React batch sessions reuse Chromium, preserve row order, and avoid output collisions", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "kavio-react-batch-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const results = await renderReactBatch({
    template: document,
    rows: [{ id: "same", props: {} }, { id: "same", props: {} }, { props: {} }, { props: {} }]
  }, { component: Frame, props: {} }, { outDir, maxSessions: 2, captureParallelism: 1, renderMode: "auto" });
  assert.equal(results.length, 4);
  assert.equal(new Set(results.map(item=>item.id)).size,4,"canonical job IDs retain original row indices");
  assert.deepEqual(results.map((item) => item.rowIndex), [0, 1, 2, 3]);
  assert.equal(new Set(results.map((item) => item.outputName)).size, 4, "worker scheduling cannot collide output names");
  assert.equal(results.reduce((total, item) => total + item.result.timings.browserLaunches, 0), 2, "two sessions are reused across four rows");
  for (const item of results) {
    assert.ok(item.result.ok, JSON.stringify(item.result));
    assert.equal(item.result.timings.requestedRenderMode, "browser-overlay", "auto cannot bypass React markup capture");
  }
});

test("React batch rejects invalid pool bounds and colliding presets before launching Chromium", async () => {
  await assert.rejects(
    renderReactBatch({ template: document, rows: [{ props: {} }] }, { component: Frame, props: {} }, { maxSessions: 0 }),
    /maxSessions/
  );
  await assert.rejects(
    renderReactBatch({
      template: { ...document, exports: [
        { name: "same name", format: "mp4", width: 160, height: 90 },
        { name: "same-name", format: "mp4", width: 160, height: 90 }
      ] },
      rows: [{ props: {} }]
    }, { component: Frame, props: {} }),
    /output collision/
  );
  for (const renderMode of ["ffmpeg-direct", "native"]) {
    await assert.rejects(
      renderReactBatch({ template: document, rows: [{ props: {} }] }, { component: Frame, props: {} }, { renderMode }),
      /requires browser-overlay/
    );
  }
});

test("React batch snapshots personalized row props before pooled sessions and keeps pixels isolated", async (t) => {
  const outDir = await mkdtemp(join(tmpdir(), "kavio-react-personalized-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const rows = [{ props: { color: "#ff0000" } }, { props: { color: "#00ff00" } }, { props: { color: "#0000ff" } }, { props: { color: "#ffff00" } }];
  const results = await renderReactBatch({ template: document, rows }, { component: Solid, props: { color: "#000000" } }, {
    outDir, maxSessions: 2, captureParallelism: 1,
    propsForRow: (row) => ({ color: row.props.color })
  });
  assert.equal(results.reduce((total, item) => total + item.result.timings.browserLaunches, 0), 2, "four personalized rows reuse two sessions");
  assert.equal(results.length,rows.length);
  for (const [index, item] of results.entries()) {
    assert.ok(item.result.ok, JSON.stringify(item.result));
    const decoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", item.result.outputPath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 160 * 90 * 3 + 1024 });
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    const pixel = decoded.stdout.subarray((45 * 160 + 80) * 3, (45 * 160 + 81) * 3);
    const expected=Buffer.from(rows[index].props.color.slice(1),"hex");
    assert.equal(pixel.length,3);
    assert.ok(pixel.every((v,c)=>Math.abs(v-expected[c])<12), `row ${index} expected ${expected.toString("hex")} but got ${pixel.toString("hex")}`);
  }
  await assert.rejects(
    renderReactBatch({ template: document, rows }, { component: Solid, props: { color: "#000" } }, {
      propsForRow: (_row, index) => index === 1 ? { color: Number.NaN } : { color: "#fff" }
    }),
    /row 1 props are invalid/
  );
});

test("personalization preflight protects input rows and rejects invalid roots without opening a browser", async ()=>{
  const rows=[{props:{color:"red"}},{props:{color:"blue"}}];
  for(const invalid of [null,2,"bad",[],Promise.resolve({}),()=>null]) {
    const seen=[];
    await assert.rejects(renderReactBatch({template:document,rows},{component:Solid,props:{color:"black"}},{
      propsForRow(row,index) {
        seen.push(index);
        assert.ok(Object.isFrozen(row.props));
        return index===1 ? invalid : {color:row.props.color};
      }
    }),/row 1 props are invalid/);
    assert.deepEqual(seen,[0,1]);
  }
  assert.equal(Object.isFrozen(rows[0].props),false);
});

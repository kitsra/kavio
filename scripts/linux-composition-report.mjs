// A second Node test reporter for release qualification. Keep the spec output
// for diagnosis and check the structured events independently of its formatting.
import assert from "node:assert/strict";
import matrix from "./composition-rc9-matrix.json" with { type: "json" };
import { basename } from "node:path";

export function requireQualification(image, native, digest) {
  assert.match(image ?? "", /^sha256:[a-f0-9]{64}$/, "Qualification requires an immutable KAVIO_TEST_LINUX_IMAGE ID");
  assert.ok(native && digest, "Qualification requires the reviewed Linux renderer and digest");
}

function expectedMatrix(mode,quick) {
  const cases = new Map();
  for (const [file, groups] of Object.entries(matrix)) {
    if (quick && file==="corpus.test.mjs") continue;
    for (const [parent, children] of Object.entries(groups)) {
      const key = file+" / "+parent;
      cases.set(key,false);
      for (const child of children) {
        const cpu = child==="cpu" || child.endsWith(" cpu");
        cases.set(key+" / "+child,mode==="portable" && cpu);
        if (mode==="macos" && cpu) {
          const metal = child.replace(/cpu$/,"metal");
          const suffix = metal.startsWith("native-transitions ") ? " rejects unsupported transitions" : "";
          cases.set(key+" / "+metal+suffix,false);
        }
      }
    }
  }
  return cases;
}

export async function* checkMatrix(source,mode,quick=false) {
  assert.ok(["linux","portable","macos"].includes(mode));
  const pending = expectedMatrix(mode,quick);
  const keys = [...pending.keys()];
  const total = pending.size;
  const presets = keys.filter(key=>key.startsWith("corpus.test.mjs / "));
  const poster = presets.some(key=>key.endsWith(" poster browser-overlay"));
  const browser = presets.filter(key=>key.endsWith(" browser-overlay")).length-Number(poster);
  const nativePresets = presets.filter(key=>key.endsWith(" cpu") && !pending.get(key)).length;
  const cpu = Object.fromEntries(["playback.test.mjs","semantics.test.mjs"].map(file=>[file,
    keys.filter(key=>key.startsWith(file+" / ") && key.endsWith(" / cpu") && !pending.get(key)).length]));
  const skips = [...pending.values()].filter(Boolean).length;
  let summary, parent, failure;
  // Node serializes test:start and test:pass in reporting order. The nested
  // location is backend.mjs, where t.test is called, not its parent's file.
  for await (const {type,data} of source) {
    if (type==="test:summary" && !data.file) {
      assert.ok(!summary,"Duplicate combined summary");
      summary = data;
    }
    // Drain the stream on a renderer failure so the spec reporter can print
    // the original assertion and any other failing fixtures before we exit.
    if (failure) continue;
    if (type==="test:fail") {
      failure = parent && data.nesting===1 ? parent+" / "+data.name : data.name;
      continue;
    }
    if (type==="test:start" && data.nesting===0) {
      assert.ok(!parent,"Unclosed fixture "+parent);
      parent = basename(data.file)+" / "+data.name;
    }
    if (type!=="test:pass") continue;
    assert.ok(parent && !summary && !data.todo,"Unexpected fixture "+data.name);
    const nested = data.nesting===1;
    if (nested) assert.equal(basename(data.file),"backend.mjs");
    else {
      assert.equal(data.nesting,0);
      assert.equal(parent,basename(data.file)+" / "+data.name);
    }
    const key = nested ? parent+" / "+data.name : parent;
    assert.ok(pending.has(key),"Unexpected or duplicate fixture "+key);
    assert.equal(Boolean(data.skip),pending.get(key),"Unexpected skip state for "+key);
    if (data.skip) assert.equal(data.skip,"Linux portable image has no native binary");
    pending.delete(key);
    if (!nested) parent = undefined;
  }
  if (failure) assert.fail("Failed fixture "+failure);
  assert.ok(summary?.success,"Missing or unsuccessful test summary");
  assert.equal(pending.size,0,"Missing fixtures "+[...pending.keys()].join(", "));
  const {tests,passed,failed,skipped,cancelled,todo} = summary.counts;
  assert.deepEqual([tests,passed,failed,skipped,cancelled,todo],[total,total-skips,0,skips,0,0],
    "Test counts disagree with the named matrix");
  yield JSON.stringify({candidate:"1.0-rc.9",mode,scope:quick?"quick":"full",tests,passed,skipped,
    browser,poster,cpu,nativePresets})+"\n";
}

export default async function* report(source) {
  yield* checkMatrix(source,process.platform==="darwin" ? "macos" :
    process.env.KAVIO_MIGRATION_PORTABLE==="1" ? "portable" : "linux",
    process.env.KAVIO_MIGRATION_QUICK==="1");
}

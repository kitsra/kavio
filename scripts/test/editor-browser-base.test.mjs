import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readOsLayer } from "../editor-browser-base.mjs";

const hash = data => createHash("sha256").update(data).digest("hex");
test("offline browser provisioning checks the archive blob and uncompressed OS identity", () => {
  const layer = Buffer.from("fixture");
  const expected = "sha256:"+hash(layer);
  for (const blob of [layer,gzipSync(layer)]) {
    const file = "blobs/sha256/"+hash(blob);
    const archive = new Map([["manifest.json",JSON.stringify([{Layers:[file]}])],[file,blob]]);
    const read = name => archive.get(name);
    assert.deepEqual(readOsLayer(read,expected),layer);
    assert.throws(()=>readOsLayer(read,"sha256:"+"0".repeat(64)),/differs/);
    archive.set(file,Buffer.from("other"));
    assert.throws(()=>readOsLayer(read,expected),/Unexpected OS blob/);
  }
  for (const manifest of [[],[{Layers:["../etc/passwd"]}],[{},{}]])
    assert.throws(()=>readOsLayer(()=>JSON.stringify(manifest),expected),assert.AssertionError);
});

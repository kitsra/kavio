import test from "node:test";
import assert from "node:assert/strict";
import { aggregateEncoderRepeatability, assertRepeatable, inspectRetainedOutput } from "./encoder-repeatability.mjs";
import { mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const digest = value => value.repeat(64);
const packets = hash => [0,1].map(pts => ({ pts_time: String(pts), dts_time: String(pts), data_hash: hash }));
const report = () => ({
  retention: "all",
  nativeBinarySha256: digest("f"),
  summary: { fixtureSha256: digest("a"), hashNative: true, hashYuv: true, isolated: true,
    height: 9, fps: 2, seconds: 1, encoder: "software", decoder: "software", pip: true },
  rows: [0, 1, 2, 3].map(round => ({ round, warmup: round === 0, outputName: `video-${round}-software.mp4`,
    decodedFrames: 2, yuvFrames: 2, bytes: 42, nativeRgbBytes: 864, nativeRgbSha256: digest("b"),
    yuvFrameHashesSha256: digest("c"), decodedHash: "SHA256="+digest("d") })),
});

test("reports bitstream repeatability when all retained payloads match", async () => {
  const evidence = await aggregateEncoderRepeatability(report(), "/evidence", async () => packets(digest("e")), async (_dir,row) => row.outputName);
  assert.equal(evidence.verdict.status, "bitstream-repeatable");
  assert.equal(evidence.stages.packets.comparisons.length, 3);
});

test("keeps compressed variation distinct from decoded repeatability", async () => {
  let call = 0;
  const evidence = await aggregateEncoderRepeatability(report(), "/evidence", async () => packets(digest(String.fromCharCode(101 + call++))), async (_dir,row) => row.outputName);
  assert.equal(evidence.verdict.status, "decoded-repeatable");
  assert.equal(evidence.verdict.firstDifference, "compressed-packet");
  assert.equal(evidence.stages.packets.bitstreamRepeatable, false);
  assert.throws(() => assertRepeatable(evidence, true), /payloads differed/);
});

test("fails decoded mismatch by default and requires strict evidence flags", async () => {
  const changed = report();
  changed.rows[2].decodedHash = "SHA256="+digest("e");
  const evidence = await aggregateEncoderRepeatability(changed, "/evidence", async () => packets(digest("e")), async (_dir,row) => row.outputName);
  assert.throws(() => assertRepeatable(evidence), /Decoded video evidence differed/);
  const lax = report();
  lax.summary.hashYuv = "true";
  await assert.rejects(aggregateEncoderRepeatability(lax, "/evidence", async () => packets(digest("e")), async (_dir,row) => row.outputName), /planar hashing/);
});

test("rejects retained symlinks before decoding", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-repeat-link-"));
  t.after(() => import("node:fs/promises").then(({rm}) => rm(dir, {recursive:true,force:true})));
  const row = report().rows[0];
  await symlink("/dev/null", join(dir, row.outputName));
  await assert.rejects(inspectRetainedOutput(dir, row), /symlink/);
});

test("rejects incomplete or unobserved evidence", async () => {
  const broken = report();
  broken.retention = "last";
  await assert.rejects(aggregateEncoderRepeatability(broken, "/evidence", async () => packets(digest("e")), async (_dir,row) => row.outputName), /retain-all/);
  broken.retention = "all";
  broken.rows[2].nativeRgbSha256 = undefined;
  await assert.rejects(aggregateEncoderRepeatability(broken, "/evidence", async () => packets(digest("e")), async (_dir,row) => row.outputName), /SHA-256/);
});

test("rejects a missing round, duplicate output and changed decoded evidence", async () => {
  const missing = report();
  missing.rows[3].round = 2;
  await assert.rejects(aggregateEncoderRepeatability(missing, "/evidence", async () => packets(digest("e")), async (_dir,row) => row.outputName), /round/);
  const duplicate = report();
  duplicate.rows[3].outputName = duplicate.rows[2].outputName;
  await assert.rejects(aggregateEncoderRepeatability(duplicate, "/evidence", async () => packets(digest("e")), async (_dir,row) => row.outputName), /does not match round/);
  const changed = report();
  await assert.rejects(aggregateEncoderRepeatability(changed, "/evidence", async () => packets(digest("e")), async () => {
    throw new Error("Retained output no longer matches recorded decode");
  }), /recorded decode/);
});

test("rejects reordered rounds and reports compressed divergence before decoded divergence", async () => {
  const shuffled = report();
  [shuffled.rows[1], shuffled.rows[2]] = [shuffled.rows[2], shuffled.rows[1]];
  await assert.rejects(aggregateEncoderRepeatability(shuffled, "/evidence"), /round/);
  const changed = report();
  changed.rows[3].decodedHash = "SHA256=" + digest("e");
  const evidence = await aggregateEncoderRepeatability(changed, "/evidence",
    file => packets(digest(file.startsWith("video-3-") ? "f" : "a")), async (_,row) => row.outputName);
  assert.equal(evidence.verdict.firstDifference, "compressed-packet");
  assert.throws(() => assertRepeatable(evidence, true), /Decoded/);
});

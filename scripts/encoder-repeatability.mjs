// Fail-closed evidence aggregator for retained benchmark-video exports.
// It verifies every observed stage and compares compressed video payloads
// without treating container metadata or audio as encoder evidence.
import assert from "node:assert/strict";
import { access, lstat, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { comparePackets, videoPackets } from "./packet-comparison.mjs";
import { decodedVideoStats } from "./decoded-video-stats.mjs";

const hash = value => {
  assert.match(value ?? "", /^[a-f0-9]{64}$/, "Missing SHA-256 evidence");
  return value;
};

function stage(rows, field, required) {
  const values = rows.map(row => row[field]);
  if (required) values.forEach(hash);
  return { identical: new Set(values).size === 1, distinct: new Set(values).size };
}

function validate(report) {
  const { summary, rows, retention } = report ?? {};
  assert.equal(retention, "all", "Repeatability evidence requires --retain-all");
  assert.equal(summary?.hashNative, true, "Repeatability evidence requires --hash-yuv native hashing");
  assert.equal(summary?.hashYuv, true, "Repeatability evidence requires --hash-yuv planar hashing");
  assert.equal(summary?.isolated, true, "Repeatability evidence requires --check-isolation");
  assert.equal(typeof summary?.pip, "boolean", "Missing strict PiP flag");
  hash(report.nativeBinarySha256);
  assert.ok(["software", "videotoolbox"].includes(summary.encoder), "Unexpected encoder");
  assert.ok(["software", "software-prefetch", "videotoolbox"].includes(summary.decoder), "Unexpected decoder");
  for (const n of [summary.height, summary.fps, summary.seconds])
    assert.ok(Number.isSafeInteger(n) && n > 0, "Invalid profile dimensions or duration");
  assert.ok(Array.isArray(rows) && rows.length === 4, "Expected exactly one warmup and three measured exports");
  assert.deepEqual(rows.map(row => row.round), [0,1,2,3], "Missing or duplicate benchmark round");
  assert.deepEqual(rows.map(row => row.warmup), [true,false,false,false], "Round zero must be the only warmup");
  assert.equal(rows.filter(row => row.warmup).length, 1, "Expected exactly one warmup");
  const measured = rows.filter(row => !row.warmup);
  assert.ok(measured.length >= 3, "Expected three measured exports");
  for (const row of rows) {
    assert.equal(row.decodedFrames, summary.fps * summary.seconds, "Incomplete decoded export");
    assert.equal(row.yuvFrames, row.decodedFrames, "Incomplete observed YUV export");
    assert.equal(row.nativeRgbBytes, summary.height * 16 / 9 * summary.height * 3 * row.decodedFrames,
      "Incomplete native RGB export");
    assert.match(row.outputName ?? "", /^video-[0-9]+-[a-z-]+\.mp4$/, "Missing retained output");
    assert.equal(row.outputName, `video-${row.round}-${summary.decoder}.mp4`, "Retained output does not match round and decoder");
    assert.match(row.decodedHash ?? "", /^SHA256=[a-f0-9]{64}$/, "Missing decoded output digest");
    assert.ok(Number.isSafeInteger(row.bytes) && row.bytes > 0, "Missing retained output byte count");
  }
  assert.equal(new Set(rows.map(row => row.outputName)).size, rows.length, "Duplicate retained output");
  return { summary, rows, measured };
}

export async function inspectRetainedOutput(directory, row) {
  const root = resolve(directory);
  const file = resolve(root, row.outputName);
  assert.equal(file, join(root, row.outputName), "Retained output escapes evidence directory");
  const link = await lstat(file);
  assert.ok(!link.isSymbolicLink(), "Retained output must not be a symlink");
  const details = await stat(file);
  assert.ok(details.isFile(), "Retained output is not a regular file");
  assert.equal(details.size, row.bytes, "Retained output byte count changed");
  const decoded = decodedVideoStats(file);
  assert.deepEqual(decoded, { decodedFrames: row.decodedFrames, decodedHash: row.decodedHash },
    "Retained output no longer matches recorded decode");
  return file;
}

// Keep packet reading injectable so the evidence rules have a fast unit test.
export async function aggregateEncoderRepeatability(report, directory, readPackets = videoPackets, inspect = inspectRetainedOutput) {
  const { summary, rows, measured } = validate(report);
  const nativeRgb = stage(rows, "nativeRgbSha256", true);
  const planarYuv = stage(rows, "yuvFrameHashesSha256", true);
  const decoded = stage(rows, "decodedHash", false);
  const outputs = new Map();
  for (const row of rows) outputs.set(row.outputName, await inspect(directory, row));
  const packetReference = await readPackets(outputs.get(rows[0].outputName));
  assert.equal(packetReference.length, rows[0].decodedFrames, "Warmup packet count does not match decoded frames");
  const packets = [];
  for (const row of rows.slice(1)) {
    const candidate = await readPackets(outputs.get(row.outputName));
    assert.equal(candidate.length, row.decodedFrames, "Packet count does not match decoded frames");
    const comparison = comparePackets(packetReference, candidate);
    packets.push({ reference: rows[0].outputName, candidate: row.outputName, ...comparison });
  }
  const packetTimingAligned = packets.every(result => result.packets > 0);
  const bitstreamRepeatable = packets.every(result => result.changed === 0);
  const decodedRepeatable = nativeRgb.identical && planarYuv.identical && decoded.identical;
  return {
    format: "kavio-encoder-repeatability-v1",
    profile: {
      fixtureSha256: hash(summary.fixtureSha256),
      nativeBinarySha256: report.nativeBinarySha256,
      excluded: summary.excluded,
      ffmpeg: summary.ffmpeg,
      encoder: summary.encoder,
      decoder: summary.decoder,
      height: summary.height,
      fps: summary.fps,
      seconds: summary.seconds,
      pip: !!summary.pip,
      isolated: summary.isolated,
    },
    samples: { warmup: rows.find(row => row.warmup).outputName, measured: measured.map(row => row.outputName) },
    stages: { nativeRgb, planarYuv, decoded, packets: { timingAligned: packetTimingAligned, bitstreamRepeatable, comparisons: packets } },
    verdict: {
      decodedRepeatable,
      bitstreamRepeatable,
      status: decodedRepeatable ? (bitstreamRepeatable ? "bitstream-repeatable" : "decoded-repeatable") : "not-repeatable",
      firstDifference: !nativeRgb.identical ? "native-rgb" : !planarYuv.identical ? "planar-yuv" :
        !bitstreamRepeatable ? "compressed-packet" : decoded.identical ? null : "decoded-video",
    },
  };
}

export function assertRepeatable(evidence, requireBitstream = false) {
  assert.ok(evidence.verdict.decodedRepeatable, "Decoded video evidence differed between retained exports");
  if (requireBitstream) assert.ok(evidence.verdict.bitstreamRepeatable, "Compressed packet payloads differed");
}

async function main() {
  const [resultsPath, reportPath, mode] = process.argv.slice(2);
  assert.ok(resultsPath && reportPath && (mode === undefined || mode === "--require-bitstream"),
    "Usage: node scripts/encoder-repeatability.mjs RESULTS_JSON NEW_REPORT_JSON [--require-bitstream]");
  const source = resolve(resultsPath);
  const destination = resolve(reportPath);
  assert.notEqual(source, destination, "Report path must be new");
  await access(source);
  const report = JSON.parse(await readFile(source, "utf8"));
  const evidence = await aggregateEncoderRepeatability(report, dirname(source));
  await writeFile(destination, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx" });
  assertRepeatable(evidence, mode === "--require-bitstream");
  console.log(JSON.stringify(evidence));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

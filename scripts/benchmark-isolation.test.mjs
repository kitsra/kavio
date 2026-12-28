import test from "node:test";
import assert from "node:assert/strict";
import { competingJobs } from "./benchmark-isolation.mjs";

test("isolation excludes own tree and shell wrappers while detecting competing jobs", () => {
  const own = [
    " 42  1 zsh -c node scripts/benchmark-motion.mjs",
    " 43 42 node scripts/benchmark-motion.mjs",
    " 45 44 /usr/bin/ffmpeg -v error",
    " 44 43 /work/kavio-native --scene example.json",
    " 99  1 /usr/bin/node server.js"
  ].join("\n");
  assert.deepEqual(competingJobs(own,43), []);
  assert.deepEqual(competingJobs(own+"\n 77  1 node --test --test-concurrency=4 a.mjs\n 78 77 /bin/ffmpeg -v error\n 79 1 cargo test",43),
    ["node-test-or-build","media","rust-build"]);
});

test("the serial matrix parent is idle but its other children and other drivers still count", () => {
  const tree = "12 1 node scripts/benchmark-matrix.mjs --run\n13 12 node scripts/benchmark-video.mjs";
  assert.deepEqual(competingJobs(tree,13),[]);
  assert.deepEqual(competingJobs(tree+"\n14 12 ffmpeg -i other.mp4\n15 1 node scripts/benchmark-matrix.mjs --run",13),
    ["media","node-test-or-build"]);
});

test("containerized codec and test processes count even when the host only sees the client",()=>{
  const base="42 1 node scripts/benchmark-video.mjs\n43 42 docker run local ffmpeg -i owned\n51 1 docker run local server";
  assert.deepEqual(competingJobs(base,42),[]);
  for (const command of ["/usr/local/bin/docker run --rm local sh -ec node --test suite.mjs","podman exec worker ffmpeg -i clip.mp4"]) {
    assert.deepEqual(competingJobs(base+"\n52 1 "+command,42),["container-test-or-media"]);
  }
});

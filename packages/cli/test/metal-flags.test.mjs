import assert from "node:assert/strict";
import test from "node:test";
import { runCli } from "./helpers/run-cli.mjs";

test("the Metal compositor is restricted to native renders", async () => {
  for (const [args, pattern] of [
    [["--compositor", "gpu", "--render-mode", "native"], /must be cpu or metal/],
    [["--compositor", "metal", "--render-mode", "ffmpeg-direct"], /requires render --render-mode native/]
  ]) {
    const result = await runCli(["render", "unused.json", ...args]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, pattern);
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { parsePaintColor } from "@kitsra/kavio-core";

test("native color parser accepts deterministic CSS and hex RGBA spellings", () => {
  const cases = [
    ["#0f8", [0, 255, 136, 255]],
    ["#0f8c", [0, 255, 136, 204]],
    ["#123456", [18, 52, 86, 255]],
    ["#12345680", [18, 52, 86, 128]],
    ["transparent", [0, 0, 0, 0]],
    ["RGB(255, 0, 127)", [255, 0, 127, 255]],
    ["rgba(12, 34, 56, .5)", [12, 34, 56, 128]],
    ["rgb(12, 34, 56, 50%)", [12, 34, 56, 128]],
    ["rgb(100% 50% 0% / 25%)", [255, 128, 0, 64]],
    ["rgba(12.5 34.5 56.5 / 0.25)", [13, 35, 57, 64]],
    ["rgb(300 -1 1e2 / 2)", [255, 0, 100, 255]],
    ["rgba(1 2 3)", [1, 2, 3, 255]]
  ];
  for (const [value, expected] of cases) assert.deepEqual(parsePaintColor(value), expected, value);
});

test("native color parser rejects malformed, ambiguous, and unsupported colors", () => {
  const invalid = [
    "", "red", "rebeccapurple", "#12", "#12345", "#123456789", "#ggg",
    "rgb()", "rgb(1, 2, 3 / 50%)", "rgb(1, 2)", "rgb(1 2 3 4)",
    "rgba(1, 2, 3, 4, 5)", "rgb(1 / 2 / 3)", "rgb(100%, 0, 0)",
    "rgb(1. 2 3)",
    "rgb(1 calc(2) 3)", "rgb(NaN 0 0)", "rgb(infinity 0 0)",
    "rgb(1 2 3) trailing", " rgb(1 2 3", "#12\n3", 12, null
  ];
  for (const value of invalid) assert.equal(parsePaintColor(value), undefined, String(value));
  assert.equal(parsePaintColor("x".repeat(257)), undefined);
});

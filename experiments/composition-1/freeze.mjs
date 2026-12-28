import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { corpus } from "./corpus.mjs";

// Produce review material on stdout only. Never refresh the baseline in a test.
export function fingerprint() {
  const local = "experiments/composition-1/";
  const inputs = [
    "packages/schema/src/index.ts",
    "packages/schema/schema/kavio-0.1.schema.json",
    ...Array.from({length:9},(_,i)=>local+"kavio-1.0-rc."+(i+1)+".schema.json"),
    local+"migrate.d.mts",local+"migrate.mjs",
    local+"migrate.test.mjs",local+"contract.mts",local+"backend.mjs",local+"corpus.mjs",local+"corpus.test.mjs",local+"playback.test.mjs",local+"semantics.test.mjs",
    "native/vendor/filmcraft/assets/fonts/NotoSerif-Regular.ttf",
    "packages/schema/test/fixtures/invalid-validation.json",
    ...corpus.map(({file})=>file)
  ];
  return Object.fromEntries(inputs.map(file=>{
    const bytes=readFileSync(new URL("../../"+file,import.meta.url));
    const data=file.endsWith(".ttf") ? bytes : bytes.toString("utf8").replaceAll("\r\n","\n");
    return [file,createHash("sha256").update(data).digest("hex")];
  }));
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url))
  console.log(JSON.stringify(fingerprint(),null,2));

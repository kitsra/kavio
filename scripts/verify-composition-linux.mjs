// Run the candidate on the portable Linux toolchain without registry access,
// host mounts, a Docker socket in the guest or a dependency installation.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { requireQualification } from "./linux-composition-report.mjs";
import { stageNative } from "./linux-native-input.mjs";
import { packages } from "./editor-artifacts.mjs";
import { corpus } from "../experiments/composition-1/corpus.mjs";

const quick = process.argv[2] === "--quick";
const qualify = process.argv[2] === "--qualify";
assert.equal(process.argv.length,quick || qualify ? 3 : 2,"Usage: node scripts/verify-composition-linux.mjs [--quick | --qualify]");
const image = process.env.KAVIO_TEST_LINUX_IMAGE;
if (qualify) requireQualification(image, process.env.KAVIO_TEST_LINUX_NATIVE, process.env.KAVIO_TEST_LINUX_NATIVE_SHA256);
const browser = process.env.KAVIO_TEST_LINUX_CHROMIUM;
assert.match(image??"",/^[a-z0-9][a-zA-Z0-9_.:/@-]*$/,"Set KAVIO_TEST_LINUX_IMAGE to a trusted local image");
assert.ok(browser?.startsWith("/"),"Set KAVIO_TEST_LINUX_CHROMIUM to the browser path inside the image");
const id = execFileSync("docker",["image","inspect",image,"--format","{{.Id}}"],{encoding:"utf8"}).trim();
assert.match(id,/^sha256:[a-f0-9]{64}$/);
if (qualify) assert.equal(id, image, "Unexpected qualification image");
const repo = fileURLToPath(new URL("../",import.meta.url));
const dir = await mkdtemp(join(tmpdir(),"kavio-linux-migration-"));
const modules = join(dir,"node_modules");
const copy = (file)=>cp(join(repo,file),join(dir,file),{recursive:true});
try {
  const arch = execFileSync("docker",["image","inspect",id,"--format","{{.Architecture}}"],{encoding:"utf8"}).trim();
  const native = process.env.KAVIO_TEST_LINUX_NATIVE;
  const digest = process.env.KAVIO_TEST_LINUX_NATIVE_SHA256;
  const [portableFlag,binary] = await stageNative(dir,arch,native,digest);
  await copy("scripts/linux-composition-report.mjs");
  await copy("scripts/composition-rc9-matrix.json");
  await mkdir(join(modules,"@kitsra"),{recursive:true});
  for (const name of packages) {
    await copy("packages/"+name+"/package.json");
    await copy("packages/"+name+"/dist");
    await symlink("../../packages/"+name,join(modules,"@kitsra","kavio-"+name));
  }
  for (const file of ["native/vendor/filmcraft/assets/fonts/NotoSerif-Regular.ttf","package.json","bin/kavio.js","packages/schema/schema","packages/schema/src/index.ts",
    "packages/schema/test/fixtures/invalid-validation.json","experiments/composition-1",
    "benchmarks/agent-editing/cuts.mjs","benchmarks/agent-editing/subtitle-interchange.test.mjs",...corpus.map(entry=>entry.file),
    ...["home","docs","packages"].map(name=>"examples/kavio-promo/assets/screenshots/"+name+".png"),
    ...["icon","lockup"].map(name=>"site/assets/brand/kavio-frame-stack-"+name+".png")]) await copy(file);
  // Only the SDK's package exports are resolved to locate its existing Ajv.
  const sdk = await realpath(join(repo,"packages/mcp/node_modules/@modelcontextprotocol/sdk"));
  const ajv = await realpath(join(dirname(dirname(sdk)),"ajv"));
  const playwright = await realpath(join(repo,"packages/render/node_modules/playwright"));
  for (const [name,src] of [["@modelcontextprotocol/sdk",sdk],["ajv",ajv],["playwright",playwright],
    ["playwright-core",join(dirname(playwright),"playwright-core")],
    ...["fast-deep-equal","fast-uri","json-schema-traverse","require-from-string"].map(dep=>[dep,join(dirname(ajv),dep)])])
    await cp(await realpath(src),join(modules,name),{recursive:true});
  const input = execFileSync("tar",[...(process.platform==="darwin"?["--no-xattrs"]:[]),"-cf","-","."],{cwd:dir,maxBuffer:128*1024*1024,env:{...process.env,COPYFILE_DISABLE:"1"}});
  console.log(quick ? "Quick checks without preset renders on" : "Full composition tests on",id,arch,"native CPU",digest??"skipped");
  const child = spawn("docker",["run","--rm","--pull=never","-i","--network","none","--read-only",
    "--user","1000:1000","--cap-drop=ALL","--security-opt=no-new-privileges","--tmpfs","/tmp:rw,exec,size=2g,mode=1777",
    "--env","HOME=/tmp","--env","NODE_PATH=","--env","KAVIO_CHROMIUM_PATH="+browser,
    "--env","KAVIO_MIGRATION_QUICK="+(quick?"1":"0"),"--env",portableFlag,"--env",binary,"--env","KAVIO_MIGRATION_E2E=1",
    "--entrypoint","/bin/sh",id,"-ec",`
      mkdir /tmp/test; cd /tmp/test; tar -xf -
      node -p "process.platform+' '+process.arch+' '+process.version"
      ffmpeg -version | head -1
      node --test --test-reporter=spec --test-reporter-destination=stdout --test-reporter=./scripts/linux-composition-report.mjs --test-reporter-destination=/tmp/qualification.json --test-concurrency=2 benchmarks/agent-editing/subtitle-interchange.test.mjs ${quick
        ? ["freeze","migrate","playback","semantics"].map(name=>"experiments/composition-1/"+name+".test.mjs").join(" ")
        : "experiments/composition-1/*.test.mjs"}
      test -s /tmp/qualification.json && cat /tmp/qualification.json || exit 1
    `],{stdio:["pipe","inherit","inherit"]});
  child.stdin.on("error",error=>{ if (error.code!=="EPIPE") throw error; });
  child.stdin.end(input);
  const [code] = await once(child,"close");
  process.exitCode = code??1;
} finally {
  await rm(dir,{recursive:true,force:true});
}

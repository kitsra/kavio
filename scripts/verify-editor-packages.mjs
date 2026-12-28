import { rehearseMac } from "./verify-editor-macos.mjs";
import { comparePackedCuts, checkPackedCaption } from "./editor-parity.mjs";
import { withLocalBrowserBase } from "./editor-browser-base.mjs";
import { cleanLinux } from "./verify-editor-clean-linux.mjs";
import { portableModules } from "./portable-modules.mjs";
// Exercise actual pnpm tarballs without installing anything or executing packaging hooks.
import { packages, writeArtifacts } from "./editor-artifacts.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "kavio-packed-"));
const modules = join(root, "node_modules");
const pkg = name => join(modules, "@kitsra", "kavio-" + name);
const env = { ...process.env, COREPACK_ENABLE_NETWORK: "0", NODE_PATH: "", KAVIO_EDIT_ROOT: root,
  KAVIO_WHISPER_PYTHON: join(root, "absent-python"), KAVIO_WHISPER_MODEL: join(root, "absent-model"),
  KAVIO_NATIVE_BINARY: join(root, "absent-native") };
const run = (binary, args, cwd = root, timeout = 90000) => execFileSync(binary, args, {
  cwd, env, encoding: "utf8", timeout, maxBuffer: 8 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
});
const pnpm = (...args) => run("corepack", ["pnpm", "--config.ignore-scripts=true", ...args], repo).trim();
const load = async path => JSON.parse(await readFile(path, "utf8"));
const destination = process.env.KAVIO_EDITOR_ARTIFACTS;
async function provenance() {
  const git = (...args) => run("git", args, repo).trim();
  return { commit:git("rev-parse","HEAD"), dirty:!!git("status","--porcelain","--untracked-files=normal"),
    lockSha256:createHash("sha256").update(await readFile(join(repo,"pnpm-lock.yaml"))).digest("hex") };
}
const inventory = [];
try {
  const source = destination ? await provenance() : undefined;
  const version = pnpm("--version");
  const [major, minor] = version.split(".").map(Number);
  assert.ok(major > 10 || (major === 10 && minor >= 16), "Unsupported package-age gate");
  const age = Number(pnpm("config", "get", "minimumReleaseAge"));
  assert.ok(age >= 4320, "Workspace package age policy is unavailable");
  assert.equal(pnpm("config", "get", "ignoreScripts"), "true");
  for (const name of packages) {
    const tar = JSON.parse(pnpm("--filter", "@kitsra/kavio-" + name, "pack", "--pack-destination", root, "--json"));
    assert.equal(tar.name, "@kitsra/kavio-" + name);
    assert.equal(dirname(resolve(tar.filename)), resolve(root));
    assert.ok(tar.files.every(f => !f.path.endsWith(".tsbuildinfo")));
    await mkdir(pkg(name), { recursive: true });
    run("tar", ["-xzf", tar.filename, "--strip-components=1", "-C", pkg(name)]);
    const manifest = await load(join(pkg(name), "package.json"));
    assert.equal(manifest.name, tar.name);
    for (const specifier of Object.values(manifest.dependencies ?? {}))
      assert.ok(!specifier.startsWith("workspace:"), "Unresolved workspace dependency");
    inventory.push({ name, file:basename(tar.filename), version: manifest.version, files: tar.files.length,
      sha256: createHash("sha256").update(await readFile(tar.filename)).digest("hex") });
  }
  // Reuse only the two installed third-party dependencies. All Kavio code runs from extracted archives.
  for (const [owner, dependency] of [["render", "playwright"], ["mcp", "@modelcontextprotocol/sdk"]]) {
    const dest = join(modules, dependency);
    await mkdir(dirname(dest), { recursive: true });
    await symlink(await realpath(join(repo, "packages", owner, "node_modules", dependency)), dest, "dir");
  }
  const bin = async (name, command) => join(pkg(name), (await load(join(pkg(name), "package.json"))).bin[command]);
  const cli = await bin("cli", "kavio");
  const mcp = await bin("mcp", "kavio-mcp");
  const invoke = (...args) => JSON.parse(run(process.execPath, [cli, "--json", ...args]));
  run("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=2",
    "-f", "lavfi", "-i", "sine=frequency=600:duration=2", "-c:v", "libx264", "-c:a", "aac", "take.mp4"]);
  await writeFile(join(root, "words.json"), JSON.stringify([{ word: "demo", start: 0.3, end: 0.8 }]));
  const consumer = fileURLToPath(new URL("./verify-editor-consumer.mjs", import.meta.url));
  await cp(consumer, join(root, "consumer.mjs"));
  await cp(join(repo,"scripts/verify-otio-mix.mjs"), join(root,"verify-otio-mix.mjs"));
  const benchmark = env.KAVIO_TEST_BENCHMARK==="1";
  async function stageBenchmark(dir) {
    if (!benchmark) return;
    await mkdir(join(dir,"benchmarks/agent-editing"),{recursive:true});
    for (const file of ["run.mjs","ten-fixture.mjs"])
      await cp(join(repo,"benchmarks/agent-editing",file),join(dir,"benchmarks/agent-editing",file));
    await mkdir(join(dir,"bin"));
    await mkdir(join(dir,"packages"));
    await symlink("../node_modules/@kitsra/kavio-cli",join(dir,"packages/cli"));
    await symlink("../packages/cli/dist/index.js",join(dir,"bin/kavio.js"));
  }
  await stageBenchmark(root);
  const python = env.KAVIO_TEST_PYTHON==="1";
  let pythonSha256, pythonWheel;
  if (python) {
    await cp(join(repo,"scripts/verify-editor-python.py"),join(root,"verify.py"));
    await cp(join(repo,"scripts/verify-editor-wheel.py"),join(root,"verify-wheel.py"));
    pythonWheel = JSON.parse(run("python3",["-I","-B",join(repo,"packages/python/pack.py"),"--wheel","."]));
    assert.equal(pythonWheel.version,inventory.find(entry=>entry.name==="cli").version+".dev0");
    assert.equal(pythonWheel.file,`kitsra_kavio_editor-${pythonWheel.version}-py3-none-any.whl`);
    await writeFile(join(root,"wheel.json"),JSON.stringify(pythonWheel));
    pythonSha256 = run("python3",["-I","-B",join(repo,"packages/python/pack.py"),"client.zip"]).trim();
    assert.equal(pythonSha256,createHash("sha256").update(await readFile(join(root,"client.zip"))).digest("hex"));
  }
  const local = JSON.parse(run(process.execPath, ["consumer.mjs"]));
  assert.equal(local.revision, invoke("edit-inspect", "timed/v2.json").revision);
  const macHome = env.KAVIO_TEST_MAC_HOME==="1" ? await rehearseMac(repo,root,local) : undefined;
  let linux, clean, freshBrowser;
  const cleanBase = env.KAVIO_TEST_LINUX_CLEAN_IMAGE;
  const browserBase = env.KAVIO_TEST_LINUX_BROWSER_BASE;
  if (browserBase !== undefined) assert.ok(env.KAVIO_TEST_LINUX_CHROMIUM, "Specify the reviewed browser path");
  const provision = cleanBase !== undefined || browserBase !== undefined;
  if (provision) assert.ok(env.KAVIO_TEST_LINUX_IMAGE, "A reviewed media image is required for clean Linux");
  if (process.env.KAVIO_TEST_LINUX_IMAGE) {
    // Send packed modules, provisioned runtime dependencies and generated inputs.
    // No host mounts, pulls, credentials, Docker socket or network inside the guest.
    assert.match(process.env.KAVIO_TEST_LINUX_IMAGE, /^[a-z0-9][a-zA-Z0-9_.:/@-]*$/);
    const guest = join(root, "guest");
    await mkdir(join(guest, "node_modules"), { recursive: true });
    await cp(join(modules, "@kitsra"), join(guest, "node_modules/@kitsra"), { recursive: true });
    await stageBenchmark(guest);
    await portableModules(repo,join(guest,"node_modules"),[["render","playwright"],["mcp","@modelcontextprotocol/sdk"]]);
    for (const file of ["consumer.mjs", "verify-otio-mix.mjs", "take.mp4", "words.json",...(python?["client.zip","verify.py","verify-wheel.py","wheel.json",pythonWheel.file]:[])])
      await cp(join(root, file), join(guest, file));
    if (provision) await cp(join(repo,"scripts/verify-editor-clean-consumer.mjs"),join(guest,"clean.mjs"));
    const input = execFileSync("tar", [...(process.platform === "darwin" ? ["--no-xattrs"] : []), "-cf", "-", "."], { cwd: guest, maxBuffer: 128 * 1024 * 1024,
      env: { ...env, COPYFILE_DISABLE: "1" } });
    async function checkClean(base, browser) {
      const clean = await cleanLinux(input, base, env.KAVIO_TEST_LINUX_IMAGE, browser);
      assert.deepEqual(clean.after.cuts.map(c => c.folder),["silent","timed"]);
      assert.equal(clean.after.cuts[1].revision,local.followUp);
      for (const cut of clean.after.cuts) {
        const path = join(root,(browser?"ubuntu-":"clean-")+cut.folder+".mp4");
        const bytes = Buffer.from(cut.sample,"base64");
        delete cut.sample;
        assert.equal(createHash("sha256").update(bytes).digest("hex"),cut.sha256);
        await writeFile(path,bytes,{flag:"wx"});
        cut.comparison = comparePackedCuts(join(root,"silent/cut.mp4"),path);
      }
      return clean;
    }
    if (cleanBase !== undefined) clean = await checkClean(cleanBase);
    if (browserBase !== undefined) {
      const verify = id => checkClean(id,env.KAVIO_TEST_LINUX_CHROMIUM);
      freshBrowser = browserBase === "from-donor"
        ? await withLocalBrowserBase(env.KAVIO_TEST_LINUX_IMAGE,verify)
        : await verify(browserBase);
    }
    linux = JSON.parse(execFileSync("docker", [
      "run", "--pull=never", "--rm", "-i", "--network", "none", "--read-only", "--cap-drop=ALL",
      "--security-opt=no-new-privileges", "--user", "1000:1000", "--tmpfs", "/tmp:rw,exec,size=1g,mode=1777",
      "--env", "HOME=/tmp", "--env", "NODE_PATH=", "--env", "KAVIO_NATIVE_BINARY=/missing",
      "--env", "KAVIO_WHISPER_MODEL=/missing", "--env", "KAVIO_WHISPER_PYTHON=/missing",
      "--env", "KAVIO_RETURN_TEST_CUT=1",
      "--env", "KAVIO_TEST_BENCHMARK="+(benchmark?"1":"0"),
      "--env", "KAVIO_TEST_PYTHON="+(python?"1":"0"),
      "--env", "KAVIO_CHROMIUM_PATH=" + (process.env.KAVIO_TEST_LINUX_CHROMIUM ?? ""),
      "--entrypoint", "/bin/sh", process.env.KAVIO_TEST_LINUX_IMAGE, "-ec",
      "mkdir /tmp/consumer; cd /tmp/consumer; tar -xf -; node consumer.mjs",
    ], { input, encoding: "utf8", timeout: 120000, maxBuffer: 1024 * 1024 }));
    assert.equal(linux.platform, "linux");
    const cut = join(root,"linux-cut.mp4");
    await writeFile(cut,Buffer.from(linux.sample,"base64"),{flag:"wx"});
    delete linux.sample;
    linux.comparison = comparePackedCuts(join(root,"timed/cut.mp4"),cut);
    if (freshBrowser) {
      const overlay = freshBrowser.browser.cut;
      assert.equal(overlay.revision,local.revision);
      const path = join(root,"ubuntu-captioned.mp4");
      const bytes = Buffer.from(overlay.sample,"base64");
      delete overlay.sample;
      assert.equal(createHash("sha256").update(bytes).digest("hex"),overlay.sha256);
      await writeFile(path,bytes,{flag:"wx"});
      overlay.comparison = comparePackedCuts(cut,path);
      overlay.cue = checkPackedCaption(join(root,"ubuntu-timed.mp4"),path);
    }
    assert.deepEqual(linux.excerptClock,local.excerptClock);
    assert.equal(linux.otioMix.revision,local.otioMix.revision);
    assert.equal(linux.revision, local.revision);
    assert.equal(linux.ingestRevision,local.ingestRevision);
    assert.equal(linux.followUp,local.followUp);
    assert.deepEqual(linux.tools,local.tools);
    assert.equal(linux.boundSourceSha256,local.boundSourceSha256);
    assert.equal(linux.sourceDigest,local.sourceDigest);
    assert.equal(linux.excerptRevision,local.excerptRevision);
    assert.equal(linux.speakerShortlistId,local.speakerShortlistId);
    if (python) assert.equal(linux.python.revision,local.python.revision);
  }
  run(process.execPath, [mcp, "emit-skill", "--out", "skills"]);
  const skill = await readFile(join(root, "skills/kavio-ai/SKILL.md"), "utf8");
  assert.ok(skill.includes("edit-apply"));
  const skillPath="plugins/kavio-ai/skills/kavio-ai/SKILL.md";
  assert.equal(skill,await readFile(join(repo,skillPath),"utf8"),"Emitted skill differs from the plugin");
  assert.equal(skill,await readFile(join(pkg("mcp"),skillPath),"utf8"),"Emitted skill differs from its archive");
  const skillSha256=createHash("sha256").update(skill).digest("hex");
  for (const file of [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", "gemini-extension.json"])
    assert.equal((await load(join(pkg("mcp"), "plugins/kavio-ai", file))).name, "kavio-ai");
  const hosts = env.KAVIO_TEST_HOSTS==="1"
    ? JSON.parse(run(process.execPath,[join(repo,"scripts/verify-editor-mcp-hosts.mjs"),mcp])) : undefined;
  if (hosts) assert.deepEqual(hosts.codex.names,[...local.tools].sort());
  const localAgent = env.KAVIO_TEST_LOCAL_AGENT === undefined ? undefined :
    JSON.parse(run(process.execPath,[join(repo,"scripts/verify-editor-mcp-hosts.mjs"),mcp,
      "--local-agent="+env.KAVIO_TEST_LOCAL_AGENT],root,1_050_000));
  if (localAgent) for (const host of [localAgent.codex,localAgent.claude]) {
    assert.deepEqual(host.names,[...local.tools].sort());
    assert.equal(host.loop.prediction.status,"passed");
    assert.equal(host.loop.edits.length,2);
    const [first,second]=host.loop.edits;
    assert.match(first.sourceDigest,/^[a-f0-9]{64}$/);
    assert.equal(second.sourceDigest,first.sourceDigest);
    const successful=host.loop.prediction.rows.filter(row=>row.code==="ok");
    assert.equal(successful.filter(row=>row.tool==="identify_edit").length,1);
    const renders=successful.filter(row=>row.tool==="render_edit");
    assert.equal(renders.length,2);
    assert.ok(renders.every(row=>row.args.expectedSourceDigest===renders[0].args.expectedSourceDigest &&
      typeof row.args.expectedSourceDigest==="string"));
  }
  // The default consumers deliberately lack speech prerequisites. Exercise
  // the same extracted CLI in a separate, explicitly opted-in host run.
  const speech = env.KAVIO_TEST_SPEECH==="1"
    ? (await import("../benchmarks/agent-editing/speech-join.mjs")).rehearseSpeech(cli) : undefined;
  const evidence = { source, speech, clean, freshBrowser, macHome, hosts, localAgent, skillSha256, platform: process.platform, arch: process.arch, node: process.version,
    sourceDigest:local.sourceDigest, boundSourceSha256:local.boundSourceSha256, journal:local.journal, audioGap:local.audioGap, otioMix:local.otioMix, benchmark:local.benchmark, excerptClock:local.excerptClock, speakerShortlistId:local.speakerShortlistId, excerptRevision:local.excerptRevision, revision:local.revision, followUp:local.followUp, decoded:local.decoded, linux, pnpm: version, minimumReleaseAge: age, inventory, checks: local.checks, tools: local.tools, python:local.python, pythonSha256, pythonWheel,
    workflows: ["bounded history and exact replay", "scene audio planning and application", "internal audio gap on CLI and MCP", "OTIO picture and independent audio playback", "no-speech", "supplied-words", "source-bound transcript reuse and mismatch rejection", "source-pinned renders and mismatch rejection", "MCP stdio ingest", "MCP excerpt selection and independent preview", "MCP follow-up and decoded playback", "verified export audit and storyboard", "rejected equal-duration MP4 substitution", "portable skill", ...(speech?["Offline speech inference and decoded word removal"]:[]),...(python?["Python zipimport revision","Python extracted wheel parity"]:[]),...(hosts?["Codex and Claude Code scripted MCP revisions"]:[]),...(localAgent?["Local model decisions through both MCP clients"]:[])] };
  if (destination) {
    assert.deepEqual(await provenance(),source,"Source revision or lockfile changed while packing");
    await writeArtifacts(resolve(destination),root,evidence);
  }
  console.log(JSON.stringify(evidence,null,2));
} finally {
  await rm(root, { force: true, recursive: true });
}

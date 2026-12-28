// Test local plugin loading without starting agent sessions or changing user settings.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = await mkdtemp(join(tmpdir(), "kavio-hosts-"));
const repo = fileURLToPath(new URL("../", import.meta.url));
const env = { ...process.env, CODEX_HOME: join(root, "codex"), CLAUDE_CONFIG_DIR: join(root, "claude"),
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
function run(binary, ...args) {
  return execFileSync(binary, args, { cwd: root, env, timeout: 30000, encoding: "utf8" }).trim();
}
try {
  await mkdir(env.CODEX_HOME);
  await mkdir(env.CLAUDE_CONFIG_DIR);
  const plugin = "plugins/kavio-ai";
  for (const path of [plugin, ".agents/plugins/marketplace.json"]) {
    await cp(join(repo, path), join(root, path), { recursive: true });
  }
  const skill = "skills/kavio-ai/SKILL.md";
  const content = await readFile(join(root, plugin, skill), "utf8");
  assert.equal(content, await readFile(join(repo, "packages/mcp", plugin, skill), "utf8"));
  for (const command of ["edit-inspect", "edit-apply", "edit-history", "kavio doctor", "doctor_edit", "ingest_edit", "analyze_edit", "read_analysis"]) assert.ok(content.includes(command));
  for (const file of [".codex-plugin/plugin.json",".claude-plugin/plugin.json","gemini-extension.json","plugin.json"]) {
    const manifest = await readFile(join(root,plugin,file),"utf8");
    assert.equal(manifest,await readFile(join(repo,"packages/mcp",plugin,file),"utf8"));
    assert.match(JSON.parse(manifest).description,/recordings/);
  }
  run("codex", "plugin", "marketplace", "add", ".");
  run("codex", "plugin", "add", "kavio-ai@kavio-local");
  const { installed } = JSON.parse(run("codex", "plugin", "list", "-m", "kavio-local", "--json"));
  assert.ok(installed.some(p => p.pluginId === "kavio-ai@kavio-local" && p.enabled));
  assert.ok(JSON.parse(run("claude", "plugin", "validate", plugin, "--strict", "--json")).success);
  const loaded = JSON.parse(run("claude", "--plugin-dir", plugin, "plugin", "list", "--json"));
  assert.ok(loaded.some(p => p.id === "kavio-ai@inline" && p.enabled));
  console.log(JSON.stringify({ codex: run("codex", "--version"), claude: run("claude", "--version"),
    pluginDiscovery: "passed", agentSession: "not run" }));
} finally {
  await rm(root, { recursive: true, force: true });
}

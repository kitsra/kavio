export * from "@kitsra/kavio-render/editor/speech";
import { alignTranscript } from "@kitsra/kavio-render/editor/speech";
import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const moduleDir = dirname(fileURLToPath(import.meta.url));
const home = homedir();
const defaultPython = join(
  home,
  "Library",
  "Application Support",
  "VoiceStudio",
  "runtime",
  "project",
  ".venv",
  "bin",
  "python"
);
const defaultModelRoot = join(
  home,
  ".cache",
  "huggingface",
  "hub",
  "models--deepdml--faster-whisper-large-v3-turbo-ct2",
  "snapshots"
);

export async function speechPaths(options = {}) {
  const python = options.python ?? process.env.KAVIO_WHISPER_PYTHON ?? defaultPython;
  const model = options.model ?? process.env.KAVIO_WHISPER_MODEL ?? (await findCachedModel());
  return { python, model };
}

/**
 * Transcribe one local media file using a pre-existing, offline Faster Whisper
 * environment.  The worker prints exactly one JSON array to stdout.
 */
export async function transcribe(source, options = {}) {
  if (typeof source !== "string" || source.length === 0) {
    throw new TypeError("source must be a non-empty local file path");
  }
  const { python, model } = await speechPaths(options);
  if (!model) {
    throw new Error("No local Faster Whisper model found. Set KAVIO_WHISPER_MODEL or pass model.");
  }
  await Promise.all([assertFile(python, "Faster Whisper Python"), assertFile(model, "Faster Whisper model")]);
  const worker = resolve(moduleDir, "speech.py");
  const args = ["-I", "-B", worker, "--model", model, "--source", resolve(source)];
  if (options.language) args.push("--language", options.language);
  const stdout = await run(python, args, {
    HF_HUB_OFFLINE: "1",
    HF_HUB_DISABLE_TELEMETRY: "1",
  });
  let words;
  try {
    words = JSON.parse(stdout);
  } catch {
    throw new Error("Faster Whisper returned invalid JSON");
  }
  return alignTranscript(words, options.audioOffset ?? 0);
}

async function findCachedModel() {
  try {
    const { readdir } = await import("node:fs/promises");
    const snapshots = await readdir(defaultModelRoot);
    for (const snapshot of snapshots.sort()) {
      const candidate = resolve(defaultModelRoot, snapshot);
      try {
        await assertFile(resolve(candidate, "model.bin"), "cached Faster Whisper model");
        return candidate;
      } catch {
        /* try next */
      }
    }
  } catch {
    /* no cache */
  }
  return undefined;
}

async function assertFile(path, label) {
  try {
    await access(path);
  } catch {
    throw new Error(`${label} is unavailable at ${path}`);
  }
}

function run(command, args, extraEnv) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolvePromise(stdout.trim())
        : reject(new Error(`Faster Whisper failed (${code}): ${stderr.trim()}`))
    );
  });
}

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { mediaProbes, runDiagnostics } from "@kitsra/kavio-render/editor/doctor";
import { speechPaths } from "./speech.mjs";

const usage = "kavio doctor [--require edit|render-video|render|transcribe|native] [--json]";
const requirements = {
  edit: ["node", "ffmpeg", "ffprobe", "editor"],
  "render-video": ["node", "ffmpeg", "ffprobe", "renderer", "mp4", "editor"],
  render: ["node", "ffmpeg", "ffprobe", "renderer", "mp4", "chromium", "editor"],
  transcribe: ["node", "ffprobe", "python", "model", "worker"],
  native: ["node", "renderer", "native"],
};

async function readableFile(path, executable = false) {
  if (!path || !(await stat(path)).isFile()) throw new Error("Missing file");
  await access(path, executable ? constants.X_OK : constants.R_OK);
}

async function speechSample(python, model) {
  const worker = fileURLToPath(new URL("speech.py", import.meta.url));
  const { stdout } = await promisify(execFile)(python,
    ["-I", "-B", worker, "--model", model, "--probe", "--language", "en"], {
      timeout: 60000, killSignal: "SIGKILL", maxBuffer: 16384,
      env: { ...process.env, HF_HUB_OFFLINE: "1", HF_HUB_DISABLE_TELEMETRY: "1" },
    });
  const result = JSON.parse(stdout);
  if (result?.probe !== "offline-inference-v1" || typeof result.version !== "string" ||
      !/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(result.version)) throw new Error("Invalid speech probe");
  return { evidence: "offline-inference", version: result.version };
}

export async function diagnose({ verifySpeech = false } = {}) {
  const { python, model } = await speechPaths();
  const native = process.env.KAVIO_NATIVE_BINARY ??
    fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));
  const probes = [
    ...mediaProbes(),
    ["editor", "Restore the CLI editor assets from the matching Kavio package.", async () => {
      for (const file of ["timeline.html", "motion-ui.js", "index.mjs"])
        await readableFile(new URL(file, import.meta.url));
      return { evidence: "files" };
    }],
    ["python", "Set KAVIO_WHISPER_PYTHON to an existing Faster Whisper interpreter or pass --words or --no-speech.",
      async () => { await readableFile(python, true); return { evidence: "executable-only" }; }],
    ["model", "Set KAVIO_WHISPER_MODEL to a local CTranslate2 model folder or pass --words or --no-speech.",
      async () => {
        for (const file of ["model.bin", "config.json"]) await readableFile(join(model, file));
        return { evidence: "files" };
      }],
    ["worker", "Restore speech.py from the CLI package.",
      async () => { await readableFile(new URL("speech.py", import.meta.url)); return { evidence: "files" }; }],
    ["native", "Set KAVIO_NATIVE_BINARY to a compiled renderer or use the browser backend.",
      async () => { await readableFile(native, true); return { evidence: "executable-only" }; }],
  ];
  if (!verifySpeech) return runDiagnostics(probes, requirements);
  probes.push(["inference", "Check the local Faster Whisper runtime, CPU int8 support and model compatibility, or pass --words or --no-speech.",
    () => speechSample(python, model), ["python", "model", "worker"]]);
  return runDiagnostics(probes, { ...requirements, transcribe: [...requirements.transcribe, "inference"] });
}

export async function doctorMain(argv) {
  const machine = argv.includes("--json");
  let parsed = false;
  try {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true, options: {
        json: { type: "boolean" }, require: { type: "string" }, help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(usage);
      return 0;
    }
    const required = values.require ?? "render";
    if (positionals.length !== 1 || positionals[0] !== "doctor" || !Object.hasOwn(requirements, required))
      throw new Error(usage);
    parsed = true;
    const report = await diagnose({ verifySpeech: required === "transcribe" });
    const ok = report.workflows[required].ready;
    if (machine) console.log(JSON.stringify({ command: "doctor", ok, required, ...report }, null, 2));
    else {
      console.log("Kavio doctor · " + report.platform + " " + report.arch);
      for (const check of report.checks)
        console.log((check.available ? "OK  " : "--  ") + check.id + "  " + (check.version ?? check.evidence ?? check.hint));
      for (const [name, workflow] of Object.entries(report.workflows))
        console.log((name === required ? "* " : "  ") + name + "  " +
          (workflow.ready ? "checks passed" : "missing " + workflow.blockers.join(", ")));
    }
    return ok ? 0 : 1;
  } catch {
    const code = parsed ? "DIAGNOSTICS_FAILED" : "INVALID_ARGUMENT";
    const message = parsed ? "Could not finish environment checks." : usage;
    if (machine) console.log(JSON.stringify({ command: "doctor", ok: false, errors: [{ code, message }] }));
    else console.error(message);
    return parsed ? 1 : 2;
  }
}

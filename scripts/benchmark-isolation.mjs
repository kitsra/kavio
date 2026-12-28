// Detect unrelated local test and benchmark workloads without saving command
// lines or killing processes. Child encoders owned by this benchmark are valid.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export function competingJobs(snapshot, ownPid = process.pid) {
  const processes = snapshot.split("\n").flatMap(line => {
    const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return row ? [{ pid: Number(row[1]), parent: Number(row[2]), command: row[3] }] : [];
  });
  const owned = new Set([ownPid]);
  for (let size = 0; size !== owned.size;) {
    size = owned.size;
    for (const row of processes) if (owned.has(row.parent)) owned.add(row.pid);
  }
  // The serial matrix driver waits synchronously for its one child. Ignore
  // only that parent, keeping siblings and independent drivers observable.
  const parent = processes.find(row => row.pid === ownPid)?.parent;
  const jobs = new Set();
  for (const { pid, command } of processes) {
    if (owned.has(pid)) continue;
    if (pid === parent && /^(?:\S*\/)?node\s+(?:\S*\/)?benchmark-matrix\.mjs(?:\s|$)/.test(command)) continue;
    if (/^(?:\S*\/)?node\s+.*(?:--test\b|\bbenchmark-[\w-]+\.mjs\b|\btsc\s+-b\b)/.test(command)) jobs.add("node-test-or-build");
    if (/^(?:\S*\/)?(?:ffmpeg|ffprobe|kavio-native|kavio-metal)(?:\s|$)/.test(command)) jobs.add("media");
    // macOS only exposes the Docker client and VM, not the test or codec
    // processes inside the container. Ignore unrelated services and builds.
    if (/^(?:\S*\/)?(?:docker|podman)\s+(?:run|exec)\s/.test(command)
        && /(?:\bnode\s+--test\b|\bbenchmark-[\w-]+\.mjs\b|\bkavio-native\b|\bffmpeg\s+-)/.test(command))
      jobs.add("container-test-or-media");
    if (/^(?:\S*\/)?(?:cargo|rustc)\s/.test(command)) jobs.add("rust-build");
  }
  return [...jobs];
}
function sample() {
  return competingJobs(execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
}
export async function beginIsolationCheck() {
  const deadline = performance.now() + 180000;
  for (let quiet = 0; quiet < 3;) {
    if (performance.now() > deadline) throw new Error("No quiet benchmark window in three minutes.");
    quiet = sample().length ? 0 : quiet + 1;
    if (quiet < 3) await delay(500);
  }
  const events = new Set();
  const timer = setInterval(() => {
    try { for (const job of sample()) events.add(job); }
    catch { events.add("monitor-unavailable"); }
  }, 1000);
  timer.unref();
  return () => { clearInterval(timer); return [...events]; };
}

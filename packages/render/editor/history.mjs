import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { inspectEdit } from "./operations.mjs";
import { planEdits } from "./planning.mjs";

const hash = text => createHash("sha256").update(text).digest("hex");
const token = /^[a-f0-9]{64}$/;
function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}
function invalid(message) { fail("INVALID_EDIT", message); }
function corrupt() { fail("HISTORY_INVALID", "History is incomplete or modified. Recover from a verified backup."); }
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
}
async function load(path, maxBytes) {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxBytes) corrupt();
  return JSON.parse(await readFile(path, "utf8"));
}
async function stored(path, maxBytes) {
  try {
    return await load(path, maxBytes);
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) corrupt();
    throw error;
  }
}
async function save(path, json) {
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(json);
    await handle.sync();
  } finally { await handle.close(); }
}

function directory(input) {
  return join(dirname(input), ".kavio-history-" + hash(basename(input)).slice(0, 24));
}
const generationPath = (dir, generation) => join(dir, String(generation).padStart(8, "0"));

async function journal(input, limits) {
  const original = await load(input, limits.maxBytes ?? Infinity);
  const dir = directory(input);
  const root = { generation: 0, revision: inspectEdit(original).revision };
  const entries = [root];
  const requests = new Map();
  const state = { dir, original, entries, requests };
  const info = await lstat(dir).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return state;
  if (!info.isDirectory()) corrupt();
  const names = (await readdir(dir)).filter(n => !n.startsWith(".pending-")).sort();
  for (const name of names) {
    const generation = entries.length;
    const folder = generationPath(dir, generation);
    if (name !== basename(folder) || !(await lstat(folder)).isDirectory()) corrupt();
    const meta = await stored(join(folder, "record.json"), 2048);
    if (!meta || meta.generation !== generation || meta.baseRevision !== entries.at(-1).revision ||
        ![meta.revision, meta.request, meta.digest].every(x => typeof x === "string" && token.test(x)) ||
        requests.has(meta.request)) corrupt();
    const entry = { generation, revision: meta.revision, baseRevision: meta.baseRevision };
    if (meta.restoreGeneration !== undefined) {
      if (!Number.isSafeInteger(meta.restoreGeneration) || entries[meta.restoreGeneration]?.revision !== meta.revision)
        corrupt();
      entry.restoreGeneration = meta.restoreGeneration;
    }
    entries.push(entry);
    requests.set(meta.request, { digest: meta.digest, entry });
  }
  return state;
}

async function snapshot(state, generation, limits) {
  if (!Number.isSafeInteger(generation) || !state.entries[generation]) invalid("Unknown history generation.");
  const project = generation === 0 ? state.original :
    await stored(join(generationPath(state.dir, generation), "project.json"), limits.maxBytes ?? Infinity);
  if (inspectEdit(project).revision !== state.entries[generation].revision) corrupt();
  limits.checkCandidate?.(project);
  return project;
}

// Count only published generations in the observed prefix. A concurrent
// append must win the same numbered directory before it can consume space.
async function historyUsage(state, { maxHistoryBytes, maxGenerations }) {
  if (maxHistoryBytes === undefined && maxGenerations === undefined) return undefined;
  for (const limit of [maxHistoryBytes, maxGenerations])
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))
      invalid("History limits must be nonnegative safe integers.");
  const generations = state.entries.length - 1;
  let bytes = 0;
  for (let i = 1; i <= generations; i++) {
    const folder = generationPath(state.dir, i);
    for (const file of ["project.json", "record.json"]) {
      const info = await lstat(join(folder, file)).catch(error => {
        if (error.code === "ENOENT") corrupt();
        throw error;
      });
      if (!info.isFile() || !Number.isSafeInteger(bytes + info.size)) corrupt();
      bytes += info.size;
    }
  }
  return { generations, bytes, maxGenerations, maxHistoryBytes };
}

export async function editHistory(input, { before, limit = 20 } = {}, limits = {}) {
  const state = await journal(resolve(input), limits);
  const head = state.entries.at(-1);
  const end = before === undefined ? head.generation + 1 : before;
  if (!Number.isSafeInteger(end) || end < 1 || end > head.generation + 1 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100) invalid("Invalid history page.");
  const start = Math.max(0, end - limit);
  const current = await snapshot(state, head.generation, limits);
  const storage = await historyUsage(state, limits);
  return { head, ...(storage && {storage}), inspection: inspectEdit(current), entries: state.entries.slice(start, end).reverse(),
    nextBefore: start || null };
}

export async function commitEdit(input, request, limits = {}) {
  input = resolve(input);
  if (!request || typeof request !== "object" || Array.isArray(request)) invalid("Expected a commit request.");
  const { baseRevision, generation, requestId, operations, restoreGeneration } = request;
  const restoring = Object.hasOwn(request, "restoreGeneration");
  const fields = ["baseRevision", "generation", "requestId", restoring ? "restoreGeneration" : "operations"];
  if (Object.keys(request).length !== fields.length || !fields.every(k => Object.hasOwn(request, k)) ||
      typeof requestId !== "string" || !/^[A-Za-z0-9._-]{1,128}$/.test(requestId) ||
      !Number.isSafeInteger(generation) || generation < 0 ||
      typeof baseRevision !== "string" || !token.test(baseRevision))
    invalid("Expected generation, baseRevision, requestId and either operations or restoreGeneration.");
  const id = hash(requestId);
  const digest = hash(JSON.stringify(stable(request)));
  const state = await journal(input, limits);
  const replay = async current => {
    const receipt = current.requests.get(id);
    if (!receipt) fail("STALE_REVISION", "The shared head changed. Read history and replan.");
    if (receipt.digest !== digest) fail("REQUEST_CONFLICT", "Request ID already used for a different edit.");
    await snapshot(current, receipt.entry.generation, limits);
    return { committed: receipt.entry, head: current.entries.at(-1), replayed: true };
  };
  if (state.requests.has(id)) return replay(state);
  const head = state.entries.at(-1);
  if (head.generation !== generation || head.revision !== baseRevision) return replay(state);
  const current = await snapshot(state, generation, limits);
  let next;
  if (restoring) {
    if (!Number.isSafeInteger(restoreGeneration) || restoreGeneration < 0 || restoreGeneration >= generation)
      invalid("Restore an earlier generation.");
    next = await snapshot(state, restoreGeneration, limits);
  } else {
    const paths = (current.sources ?? [current]).map(item => resolve(dirname(input), item.source));
    next = planEdits(current, { baseRevision, operations }, paths, limits).project;
  }
  const json = JSON.stringify(next) + "\n";
  if (limits.maxBytes && Buffer.byteLength(json) > limits.maxBytes) invalid("Revision exceeds the project size limit.");
  const entry = { generation: generation + 1, revision: inspectEdit(next).revision, baseRevision,
    ...(restoring ? { restoreGeneration } : {}) };
  const record = JSON.stringify({ ...entry, request: id, digest });
  const storage = await historyUsage(state, limits);
  if (storage && (entry.generation > (storage.maxGenerations ?? Infinity) ||
      Buffer.byteLength(json) + Buffer.byteLength(record) > (storage.maxHistoryBytes ?? Infinity) - storage.bytes))
    fail("HISTORY_LIMIT", "Shared history is full. Check out the head to a fresh sibling and continue there.");
  await mkdir(state.dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(state.dir)).isDirectory()) corrupt();
  const pending = await mkdtemp(join(state.dir, ".pending-"));
  try {
    await save(join(pending, "project.json"), json);
    await save(join(pending, "record.json"), record);
    // A nonempty generation directory cannot be replaced by another rename.
    // The complete snapshot and receipt become visible together, without a lock.
    try {
      await rename(pending, generationPath(state.dir, entry.generation));
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error.code)) throw error;
      const latest = await journal(input, limits);
      if (latest.entries.length === state.entries.length) throw error;
      return await replay(latest);
    }
    return { committed: entry, head: entry, replayed: false };
  } finally { await rm(pending, { recursive: true, force: true }); }
}

export async function checkoutEdit(input, generation, output, limits = {}) {
  input = resolve(input);
  output = resolve(output);
  if (dirname(output) !== dirname(input) || !output.endsWith(".json"))
    invalid("Choose a sibling JSON file for checkout.");
  const state = await journal(input, limits);
  const project = await snapshot(state, generation, limits);
  const pending = await mkdtemp(join(dirname(input), ".kavio-checkout-"));
  try {
    const temp = join(pending, "snapshot.json");
    await save(temp, JSON.stringify(project) + "\n");
    // Never hard-link the stored history to an editable working file.
    await link(temp, output);
    return { ...state.entries[generation], filename: basename(output) };
  } finally { await rm(pending, { recursive: true, force: true }); }
}

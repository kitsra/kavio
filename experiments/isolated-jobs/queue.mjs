import { configureStorage, prepareReceipts, prepareUsage, report, transaction } from "./usage.mjs";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";

export const maxInput = 16 * 1024 * 1024;
const maxOutput = 32 * 1024 * 1024;
const maximumMs = 60000;

function requireValue(valid, code) {
  if (!valid) throw Object.assign(new Error(code),{code});
}
const identifier = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(value);

function brief({ media, ranges }) {
  requireValue(Buffer.isBuffer(media) && media.length > 0 && media.length <= maxInput,"INPUT_LIMIT");
  requireValue(Array.isArray(ranges) && ranges.length > 0 && ranges.length <= 16,"CUT_LIMIT");
  let frames = 0;
  const cuts = Array.from(ranges, range=>{
    requireValue(Array.isArray(range) && range.length === 2,"INVALID_RANGE");
    const [start,length] = range;
    requireValue(Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(length) &&
      length > 0 && start + length <= 14400,"INVALID_RANGE");
    frames += length;
    return [start,length];
  });
  requireValue(frames <= 720,"FRAME_LIMIT");
  const spec = JSON.stringify(cuts);
  return {frames,spec,hash:createHash("sha256").update(spec).update(media).digest("hex")};
}

// A single trusted supervisor owns a private database. The worker sees only one job.
export function openQueue(path, execute, {
  now = Date.now, retentionMs = 3600000, microsPerSecond = 10, microsPerGiBHour = 0, microsPerGiBRead = 0,
  maxRetainedBytes = 1024 ** 3, maxDatabaseBytes = 1280 * 1024 ** 2, maxJobs = 256,
  receiptRetentionMs = 0, maxReceipts = 1024
} = {}) {
  requireValue(Number.isSafeInteger(retentionMs) && retentionMs > 0 && retentionMs <= 86400000,"RETENTION_LIMIT");
  for (const rate of [microsPerSecond,microsPerGiBHour,microsPerGiBRead])
    requireValue(Number.isSafeInteger(rate) && rate >= 0 && rate <= 1000000,"RATE_LIMIT");
  requireValue(Number.isSafeInteger(maxRetainedBytes) && maxRetainedBytes >= maxOutput,"STORAGE_LIMIT");
  requireValue(Number.isSafeInteger(maxJobs) && maxJobs > 0,"JOB_LIMIT");
  requireValue(Number.isSafeInteger(receiptRetentionMs) && receiptRetentionMs >= 0 &&
    receiptRetentionMs <= 86400000,"RECEIPT_RETENTION_LIMIT");
  requireValue(Number.isSafeInteger(maxReceipts) && maxReceipts > 0 && maxReceipts <= 4096,"RECEIPT_LIMIT");
  const db = new DatabaseSync(path);
  let storage, receipts;
  try {
    storage = configureStorage(db,maxDatabaseBytes);
    transaction(db,()=>{
      db.exec(`CREATE TABLE IF NOT EXISTS jobs (
        tenant TEXT, token TEXT, id TEXT UNIQUE, hash TEXT, state TEXT, created INTEGER,
        expires INTEGER, frames INTEGER, spec TEXT, media BLOB, output BLOB,
        elapsed INTEGER DEFAULT 0, rate INTEGER, attempts INTEGER DEFAULT 0,
        PRIMARY KEY (tenant,token)
      ) STRICT;`);
      prepareUsage(db);
      receipts=prepareReceipts(db,receiptRetentionMs,maxReceipts);
      db.exec("UPDATE jobs SET state='cancelled' WHERE state='cancelling'");
      db.prepare(`UPDATE usage SET released=? WHERE id IN
        (SELECT id FROM jobs WHERE state='running' AND attempts>=2)`).run(now());
      db.exec(`UPDATE jobs SET state='failed',
        media=CASE WHEN attempts < 2 THEN media END,
        spec=CASE WHEN attempts < 2 THEN spec END WHERE state='running'`);
    });
  } catch (error) {
    db.close();
    if (error.errcode === 5 || error.errcode === 6) requireValue(false,"SUPERVISOR_BUSY");
    throw error;
  }
  const active = new Map();
  const sql = query=>db.prepare(query);
  function capacity() {
    const counts=sql(`SELECT count(*) AS jobs, coalesce(sum(CASE WHEN media IS NOT NULL THEN ?
      ELSE coalesce(length(output),0) END),0) AS reservedBytes,
      coalesce(sum(coalesce(length(media),0)+coalesce(length(output),0)),0) AS retainedBytes FROM jobs`).get(maxOutput);
    return {...storage(),...counts,maxRetainedBytes,maxJobs,active:active.size};
  }
  function sweep() {
    const at = now();
    const expired = sql("SELECT id FROM jobs WHERE expires <= ? AND state IN ('running','cancelling')").all(at);
    for (const {id} of expired) active.get(id)?.abort("expired");
    const condition = "expires <= ? AND state NOT IN ('running','cancelling')";
    const remove = ()=>{
      if (receipts) {
        receipts.expire(at);
        for (const {id} of sql("SELECT id FROM jobs WHERE "+condition).all(at)) receipts.finish(id,at);
      }
      return sql("DELETE FROM jobs WHERE "+condition).run(at).changes;
    };
    return receipts && !db.isTransaction ? transaction(db,remove) : remove();
  }
  function reclaim() {
    requireValue(active.size === 0,"BUSY");
    const before = storage();
    if (before.incrementalReclaim && before.reusableBytes)
      db.exec("PRAGMA incremental_vacuum(128)");
    return before.databaseBytes-storage().databaseBytes;
  }
  sweep();
  const cleanup = setInterval(()=>{
    sweep();
    if (!active.size) reclaim();
  },Math.min(retentionMs,60000));
  cleanup.unref();
  function tenantScope(tenant) {
    requireValue(identifier(tenant),"INVALID_TENANT");
    function read(id) {
      sweep();
      const row = sql(`SELECT id,state,frames,created,expires,attempts,elapsed AS workerMs,
        length(output) AS outputBytes, rate AS microsPerSecond FROM jobs WHERE tenant=? AND id=? AND expires>?`).get(tenant,id,now());
      requireValue(row,"NOT_FOUND");
      // Preserve the public running state until the worker has actually stopped.
      if (row.state === "cancelling") row.state = "running";
      return report(row,sql("SELECT * FROM usage WHERE id=?").get(id),now());
    }
    function submit(token,input) {
      requireValue(identifier(token),"INVALID_TOKEN");
      const {frames,spec,hash} = brief(input);
      sweep();
      return transaction(db,()=>{
        const prior = sql("SELECT id,hash FROM jobs WHERE tenant=? AND token=?").get(tenant,token);
        if (prior) {
          requireValue(prior.hash === hash,"TOKEN_CONFLICT");
          return read(prior.id);
        }
        const totals = sql("SELECT count(*) AS jobs, sum(frames) AS frames FROM jobs WHERE tenant=?").get(tenant);
        requireValue(totals.jobs < 4 && totals.frames + frames <= 1440,"TENANT_QUOTA");
        // A pending job trades its input for at most one output. Reserve the
        // full output up front so concurrent completions cannot exceed the cap.
        const used = capacity();
        requireValue(used.jobs < maxJobs && used.reservedBytes <= maxRetainedBytes-maxOutput,"GLOBAL_QUOTA");
        const id = randomUUID(), created = now();
        receipts?.reserve(id,created+retentionMs);
        sql(`INSERT INTO jobs (tenant,token,id,hash,state,created,expires,frames,spec,media,rate)
          VALUES (?,?,?,?,'queued',?,?,?,?,?,?)`).run(tenant,token,id,hash,created,created+retentionMs,frames,spec,input.media,microsPerSecond);
        sql("INSERT INTO usage (id,inputBytes,storageRate,readRate) VALUES (?,?,?,?)")
          .run(id,input.media.length,microsPerGiBHour,microsPerGiBRead);
        return read(id);
      });
    }
    function cancel(id) {
      const row = read(id);
      if (["running","queued","failed"].includes(row.state)) {
        // Commit before abort. The supervisor can exit synchronously inside a
        // signal listener, and the worker may continue holding its own copy.
        const running = row.state === "running";
        transaction(db,()=>{
          sql("UPDATE jobs SET state=?,media=NULL,spec=NULL WHERE tenant=? AND id=?")
            .run(running ? "cancelling" : "cancelled",tenant,id);
          sql("UPDATE usage SET released=coalesce(released,?) WHERE id=?").run(now(),id);
        });
        if (running) active.get(id)?.abort();
      }
      return read(id);
    }
    async function run(id) {
      const prior = read(id);
      if (prior.state === "completed" || prior.state === "cancelled") return prior;
      requireValue(prior.attempts < 2,"RETRY_LIMIT");
      requireValue(active.size < 2 && !sql("SELECT 1 FROM jobs WHERE tenant=? AND state IN ('running','cancelling')").get(tenant),"BUSY");
      const job = sql(`UPDATE jobs SET state='running',attempts=attempts+1 WHERE tenant=? AND id=?
        AND state IN ('queued','failed') RETURNING media,spec`).get(tenant,id);
      requireValue(job,"BUSY");
      const controller = new AbortController();
      active.set(id,controller);
      const start = now();
      const timeout = setTimeout(()=>controller.abort("timeout"),Math.min(maximumMs,Math.max(0,prior.expires-start)));
      let output = null, state = "failed";
      try {
        const bytes = await execute({media:Buffer.from(job.media),ranges:JSON.parse(job.spec)},controller.signal);
        requireValue(Buffer.isBuffer(bytes) && bytes.length && bytes.length <= maxOutput,"OUTPUT_LIMIT");
        output = bytes;
        state = "completed";
      } catch {
        // Do not copy untrusted process logs or recording content into job metadata.
      } finally {
        clearTimeout(timeout);
        active.delete(id);
        if (controller.signal.aborted) {
          // A timeout may already have fired when a cancellation arrives.
          const cancelled = sql("SELECT 1 FROM jobs WHERE id=? AND state='cancelling'").get(id);
          state = controller.signal.reason === "timeout" && !cancelled ? "failed" : "cancelled";
          output = null;
        }
        const finished = now();
        if (finished >= prior.expires || controller.signal.reason === "expired") {
          transaction(db,()=>{
            receipts?.finish(id,finished,Math.max(0,finished-start));
            sql("DELETE FROM jobs WHERE tenant=? AND id=?").run(tenant,id);
          });
        } else {
          const settle = (outcome,bytes)=>transaction(db,()=>{
            const retryable = outcome === "failed" && prior.attempts === 0;
            sql(`UPDATE jobs SET state=?,output=?,elapsed=elapsed+?,
              media=CASE WHEN ? THEN media END,spec=CASE WHEN ? THEN spec END WHERE tenant=? AND id=?`)
              .run(outcome,bytes,Math.max(0,finished-start),+retryable,+retryable,tenant,id);
            if (!retryable) sql("UPDATE usage SET released=coalesce(released,?) WHERE id=?").run(finished,id);
          });
          try { settle(state,output); }
          catch (error) {
            if (error.code !== "DATABASE_LIMIT" || !output) throw error;
            settle("failed",null);
            throw error;
          }
        }
      }
      return read(id);
    }
    function purge(id) {
      const row = read(id);
      requireValue(row.state !== "running","BUSY");
      transaction(db,()=>{
        receipts?.finish(id,now());
        sql("DELETE FROM jobs WHERE tenant=? AND id=?").run(tenant,id);
      });
    }
    function download(id) {
      requireValue(read(id).state === "completed","NO_OUTPUT");
      return transaction(db,()=>{
        const bytes=Buffer.from(sql("SELECT output FROM jobs WHERE tenant=? AND id=?").get(tenant,id).output);
        sql("UPDATE usage SET reads=reads+1 WHERE id=?").run(id);
        return bytes;
      });
    }
    return {read,submit,cancel,run,download,purge};
  }
  // Only control-plane fingerprints are retained. The highest row is the
  // active pin. A unique history prevents reintroducing a retired issuer.
  let issuerPin;
  const hasIssuerHistory=()=>sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grant_issuers'").get();
  const latestIssuer=()=>sql("SELECT * FROM grant_issuers ORDER BY id DESC LIMIT 1").get();
  function bindIssuer(audience,fingerprint,initialize=false) {
    const valid=value=>typeof value==="string" && /^([A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(value);
    requireValue(identifier(audience) && valid(fingerprint) && typeof initialize==="boolean","ISSUER_PIN");
    const insert=value=>sql("INSERT INTO grant_issuers(audience,pin) VALUES(?,?)").run(audience,value);
    transaction(db,()=>{
      if (sql("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grant_policy'").get()) {
        const previous=sql("SELECT audience FROM grant_policy WHERE slot=1").get();
        requireValue(!previous || previous.audience===audience,"ISSUER_PIN");
      }
      const exists=hasIssuerHistory();
      requireValue(initialize ? !exists : exists,"ISSUER_PIN");
      if (initialize) {
        db.exec("CREATE TABLE grant_issuers(id INTEGER PRIMARY KEY, audience TEXT NOT NULL, pin TEXT NOT NULL UNIQUE) STRICT");
        insert(fingerprint);
      }
      const row=latestIssuer();
      requireValue(row?.audience===audience && row.pin===fingerprint,"ISSUER_PIN");
    });
    issuerPin=fingerprint;
    let bound=fingerprint;
    const active=()=>bound===issuerPin;
    return {active,rotate(next) {
      requireValue(active() && valid(next),"ISSUER_PIN");
      transaction(db,()=>{
        const row=latestIssuer();
        requireValue(row?.audience===audience && row.pin===bound &&
          !sql("SELECT 1 FROM grant_issuers WHERE pin=?").get(next),"ISSUER_PIN");
        insert(next);
      });
      bound=issuerPin=next;
    }};
  }
  // Keep the accepted generation across supervisor restarts, including
  // an empty revocation policy. Never save job client identities or credentials.
  let currentPolicy;
  function acceptPolicy({audience,generation,digest}) {
    requireValue(identifier(audience) && Number.isSafeInteger(generation) && generation>0 &&
      typeof digest==="string" && /^[a-f0-9]{64}$/.test(digest),"INVALID_POLICY");
    if (currentPolicy?.digest===digest && currentPolicy.generation===generation &&
        currentPolicy.audience===audience) return currentPolicy.active;
    transaction(db,()=>{
      if (hasIssuerHistory()) requireValue(latestIssuer()?.audience===audience,"STALE_POLICY");
      db.exec(`CREATE TABLE IF NOT EXISTS grant_policy (
        slot INTEGER PRIMARY KEY CHECK(slot=1), audience TEXT NOT NULL,
        generation INTEGER NOT NULL, digest TEXT NOT NULL
      ) STRICT`);
      const previous=sql("SELECT * FROM grant_policy WHERE slot=1").get();
      requireValue(!previous || (previous.audience===audience &&
        (generation>previous.generation || (generation===previous.generation && digest===previous.digest))),
        "STALE_POLICY");
      sql("INSERT OR REPLACE INTO grant_policy VALUES(1,?,?,?)").run(audience,generation,digest);
    });
    const active=()=>currentPolicy?.active===active;
    currentPolicy={audience,generation,digest,active};
    return active;
  }
  function pendingReceipts() {
    sweep();
    return receipts?.pending(now()) ?? [];
  }
  function acknowledgeReceipt(id) {
    sweep();
    return receipts?.acknowledge(id) ?? false;
  }
  return {tenantScope,sweep,capacity,reclaim,bindIssuer,acceptPolicy,pendingReceipts,acknowledgeReceipt,close(){
    requireValue(active.size === 0,"BUSY");
    clearInterval(cleanup);
    currentPolicy=undefined;
    issuerPin=undefined;
    db.close();
  }};
}

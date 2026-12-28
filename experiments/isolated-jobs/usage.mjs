// Fixed-point estimates. Rates are supplied by the supervisor and frozen on
// admission. Keep the byte counters separate from the large media BLOBs.
export function configureStorage(db, maxDatabaseBytes) {
  // Hold SQLite's OS lock until close. A second process must never recover
  // a still-running supervisor's attempts as if their owner had crashed.
  db.exec("PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_size_limit=0;");
  // Enabling pointer maps on a populated legacy file requires a full
  // rebuild. Never perform that unbounded rewrite during startup.
  const currentPages = db.prepare("PRAGMA page_count").get().page_count;
  if (currentPages === 0) db.exec("PRAGMA auto_vacuum=INCREMENTAL");
  const incrementalReclaim = db.prepare("PRAGMA auto_vacuum").get().auto_vacuum === 2;
  const pageSize = db.prepare("PRAGMA page_size").get().page_size;
  const pages = Math.floor(maxDatabaseBytes/pageSize);
  if (!Number.isSafeInteger(maxDatabaseBytes) || pages < 16 || pages > 2147483646 ||
      currentPages > pages ||
      db.prepare("PRAGMA max_page_count="+pages).get().max_page_count !== pages)
    throw Object.assign(new Error("DATABASE_LIMIT"),{code:"DATABASE_LIMIT"});
  db.exec("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE;");
  return () => {
    const allocated = db.prepare("PRAGMA page_count").get().page_count;
    const free = db.prepare("PRAGMA freelist_count").get().freelist_count;
    return {incrementalReclaim,databaseBytes:allocated*pageSize,reusableBytes:free*pageSize,databaseLimitBytes:pages*pageSize};
  };
}

export function prepareUsage(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS usage (
    id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
    inputBytes INTEGER, released INTEGER, reads INTEGER NOT NULL DEFAULT 0,
    storageRate INTEGER NOT NULL, readRate INTEGER NOT NULL, partial INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT INTO usage(id,inputBytes,storageRate,readRate,partial)
    SELECT id,length(media),0,0,1 FROM jobs WHERE NOT EXISTS (SELECT 1 FROM usage WHERE usage.id=jobs.id);
  UPDATE usage SET partial=1 WHERE id IN (SELECT id FROM jobs WHERE state IN ('running','cancelling'));`);
}

// SQLite may end a transaction itself on SQLITE_FULL.
export function transaction(db, fn) {
  try {
    db.exec("BEGIN EXCLUSIVE");
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    if (error.errcode === 13) throw Object.assign(new Error("DATABASE_LIMIT"),{code:"DATABASE_LIMIT"});
    throw error;
  }
}

function charge(amount,rate,scale) {
  const divisor = BigInt(scale);
  return Number((BigInt(amount)*BigInt(rate)+divisor-1n)/divisor);
}

export function report(row,meter,at) {
  const {inputBytes,released,reads,storageRate,readRate,partial}=meter;
  const end=Math.min(at,row.expires);
  const inputMs=Math.max(0,Math.min(end,released??end)-row.created);
  const outputMs=released===null ? 0 : Math.max(0,end-Math.max(row.created,released));
  const retainedByteMs=(inputBytes??0)*inputMs+(row.outputBytes??0)*outputMs;
  const outputReadBytes=(row.outputBytes??0)*reads;
  const costs={
    worker:charge(row.workerMs,row.microsPerSecond,1000),
    storage:charge(retainedByteMs,storageRate,1024**3*3600000),
    outputReads:charge(outputReadBytes,readRate,1024**3)
  };
  return {...row,usage:{partial:Boolean(partial),inputBytes,retainedByteMs,outputReads:reads,outputReadBytes,
    microsPerGiBHour:storageRate,microsPerGiBRead:readRate},
    costMicros:costs,estimatedMicros:costs.worker+costs.storage+costs.outputReads};
}

// Optional supervisor-only outbox. Reserve space before accepting media so
// finalizing a job never needs an unbounded allocation at the storage limit.
export function prepareReceipts(db, ttl, limit) {
  const sql = query=>db.prepare(query);
  if (!ttl && !sql("SELECT 1 FROM sqlite_schema WHERE name='usage_receipts'").get()) return;
  db.exec(`CREATE TABLE IF NOT EXISTS usage_receipts (
    id TEXT PRIMARY KEY, ttl INTEGER NOT NULL, deadline INTEGER NOT NULL, body BLOB NOT NULL
  ) STRICT`);
  const size=1024;
  function reserve(id,expires) {
    if (!ttl) return;
    if (sql("SELECT count(*) AS n FROM usage_receipts").get().n>=limit)
      throw Object.assign(new Error("GLOBAL_QUOTA"),{code:"GLOBAL_QUOTA"});
    sql("INSERT INTO usage_receipts VALUES(?,?,?,zeroblob(?))").run(id,ttl,expires+ttl,size);
  }
  function finish(id,at,elapsed=0) {
    const slot=sql("SELECT ttl,deadline FROM usage_receipts WHERE id=? AND ttl>0").get(id);
    if (!slot) return;
    if (slot.deadline<=at) {
      sql("DELETE FROM usage_receipts WHERE id=?").run(id);
      return;
    }
    const row=sql(`SELECT id,tenant,state,frames,created,expires,attempts,elapsed AS workerMs,
      length(output) AS outputBytes,rate AS microsPerSecond FROM jobs WHERE id=?`).get(id);
    row.workerMs+=elapsed;
    if (row.state==="running" || row.state==="cancelling") row.state="cancelled";
    const end=Math.min(at,row.expires), deadline=end+slot.ttl;
    const final=report(row,sql("SELECT * FROM usage WHERE id=?").get(id),end);
    const data=JSON.stringify({version:1,...final,closedAt:end,reason:end===row.expires?"expired":"purged",deadline});
    // Identifiers are bounded ASCII and the remaining fields are numbers or enums.
    // Replace the reserved blob in place. A zero TTL marks a finalized receipt.
    if (Buffer.byteLength(data)>size) throw Error("Receipt exceeds reserved space");
    sql("UPDATE usage_receipts SET ttl=0,deadline=?,body=? WHERE id=?")
      .run(deadline,Buffer.from(data.padEnd(size)),id);
  }
  function expire(at) {
    sql("DELETE FROM usage_receipts WHERE deadline<=?").run(at);
  }
  function pending(at) {
    return sql("SELECT body FROM usage_receipts WHERE ttl=0 AND deadline>? ORDER BY deadline,id LIMIT 100")
      .all(at).map(({body})=>JSON.parse(Buffer.from(body).toString()));
  }
  function acknowledge(id) {
    return sql("DELETE FROM usage_receipts WHERE id=? AND ttl=0").run(id).changes===1;
  }
  return {reserve,finish,expire,pending,acknowledge};
}

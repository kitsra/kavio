// One trusted issuer per database. Commit the exact signed snapshot before
// delivery so restart can replay the same generation without extending it.
import { createPublicKey } from "node:crypto";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { configureStorage, transaction } from "./usage.mjs";
import { signGrantPolicy, verifyGrantPolicy } from "./grant-policy.mjs";

function requireState(ok) {
  if (!ok) throw Object.assign(new Error("Issuer state mismatch."),{code:"ISSUER_STATE"});
}

export function openGrantIssuer(file,{audience,privateKey,now=Date.now,initialize=false}) {
  requireState(typeof audience==="string" && /^[A-Za-z0-9_-]{1,80}$/.test(audience) &&
    privateKey?.type==="private" && privateKey.asymmetricKeyType==="ed25519");
  const publicKey=createPublicKey(privateKey);
  const identity=publicKey.export({format:"der",type:"spki"}).toString("base64");
  requireState(initialize===true || (initialize===false && existsSync(file)));
  const db=new DatabaseSync(file);
  const read=()=>db.prepare("SELECT * FROM issuer WHERE id=1").get();
  function inspect() {
    const row=read();
    requireState(row?.audience===audience && row.identity===identity);
    if (row.generation===0) {
      requireState(row.payload===null && row.signature===null);
      return {generation:0};
    }
    const envelope={payload:row.payload,signature:row.signature};
    // Verify even an expired record before using its generation as a floor.
    const policy=verifyGrantPolicy(publicKey,audience,envelope,row.issuedAt);
    requireState(policy.generation===row.generation && policy.issuedAt===row.issuedAt);
    return {generation:policy.generation,issuedAt:policy.issuedAt,expires:policy.expires,envelope};
  }
  try {
    // Check the database identity before changing its storage settings.
    if (initialize) requireState(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table'").get());
    else inspect();
    configureStorage(db,4*1024*1024);
    db.exec("PRAGMA synchronous=FULL");
    transaction(db,()=>{
      if (initialize) {
        requireState(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table'").get());
        db.exec(`CREATE TABLE issuer (id INTEGER PRIMARY KEY CHECK(id=1), audience TEXT NOT NULL,
          identity TEXT NOT NULL, generation INTEGER NOT NULL, issuedAt INTEGER,
          payload TEXT, signature TEXT) STRICT`);
        db.prepare("INSERT INTO issuer(id,audience,identity,generation) VALUES(1,?,?,0)").run(audience,identity);
      }
      inspect();
    });
  } catch(error) { db.close(); throw error; }
  let latestTime=0;
  const clock=()=>latestTime=Math.max(latestTime,now());
  function current() {
    const {generation,issuedAt,expires,envelope}=inspect();
    const time=clock();
    return {generation,envelope:time>=issuedAt && time<expires ? envelope : null};
  }
  function issue({expectedGeneration,grants,expires}) {
    return transaction(db,()=>{
      const prior=inspect();
      const issuedAt=clock();
      requireState(prior.generation===expectedGeneration && issuedAt>=(prior.issuedAt??0));
      const generation=prior.generation+1;
      const envelope=signGrantPolicy(privateKey,{audience,generation,issuedAt,expires,grants});
      db.prepare("UPDATE issuer SET generation=?,issuedAt=?,payload=?,signature=? WHERE id=1")
        .run(generation,issuedAt,envelope.payload,envelope.signature);
      return envelope;
    });
  }
  return {current,issue,close:()=>db.close()};
}

// Private control channel. Never mount this listener on the public job API.
import { createServer, request } from "node:https";
import { checkServerIdentity } from "node:tls";
import { X509Certificate } from "node:crypto";

const path="/v1/service-grants";
const limit=1024*1024+256;
const failure=()=>new Error("Grant delivery failed.");

function pin(cert) {
  const leaf=new X509Certificate(cert);
  if (leaf.ca) throw failure();
  return leaf.fingerprint256;
}

async function json(stream,max) {
  const length=Number(stream.headers["content-length"]);
  if (!Number.isSafeInteger(length) || length<1 || length>max ||
      stream.headers["content-type"]!=="application/json" || stream.headers["content-encoding"]) throw failure();
  const chunks=[];
  let size=0;
  for await (const chunk of stream) {
    size+=chunk.length;
    if (size>length) throw failure();
    chunks.push(chunk);
  }
  if (size!==length) throw failure();
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createGrantListener(service,{key,cert,ca,issuerCert,initializePin=false}) {
  function client(cert,recovering=false) {
    const leaf=new X509Certificate(cert);
    const expires=Date.parse(leaf.validTo),now=Date.now();
    if (leaf.ca || !(Date.parse(leaf.validFrom)<=now && (now<expires || recovering)) ||
        (leaf.keyUsage && !leaf.keyUsage.includes("1.3.6.1.5.5.7.3.2"))) throw failure();
    return {fingerprint:leaf.fingerprint256,expires};
  }
  let issuer=client(issuerCert,!!service?.bindIssuer && initializePin===false);
  const retired=new Set();
  if (!ca || typeof service?.install!=="function") throw failure();
  if (initializePin && !service.bindIssuer) throw failure();
  const active=accepted=>accepted===issuer && Date.now()<accepted.expires && (!binding || binding.active());
  const server=createServer({key,cert,ca,requestCert:true,rejectUnauthorized:true,
    minVersion:"TLSv1.3",handshakeTimeout:5000,headersTimeout:5000,requestTimeout:10000,
    connectionsCheckingInterval:1000,maxHeaderSize:4096},async (req,res)=>{
    const reply=(status,body="")=>{
      res.writeHead(status,{"content-type":"application/json","content-length":Buffer.byteLength(body),
        "cache-control":"no-store",connection:"close"});
      res.end(body);
    };
    const accepted=issuer;
    if (!req.socket.authorized || req.socket.getPeerCertificate()?.fingerprint256!==accepted.fingerprint ||
        !active(accepted)) return reply(403);
    if (req.method!=="PUT" || req.url!==path) return reply(404);
    try {
      const envelope=await json(req,limit);
      // Rotation may have completed while the sender was uploading.
      if (!active(accepted)) return reply(403);
      const ack=service.install(envelope);
      reply(200,JSON.stringify(ack));
    } catch (error) {
      reply(error.code==="STALE_POLICY"?409:error.code==="INVALID_POLICY"?422:400);
    }
  });
  const binding=service.bindIssuer?.(issuer.fingerprint,initializePin);
  // Local operator capability only. Never accept pins from a policy or HTTP request.
  server.rotateIssuer=(expected,replacement)=>{
    const next=client(replacement);
    if (pin(expected)!==issuer.fingerprint || next.fingerprint===issuer.fingerprint ||
        retired.has(next.fingerprint)) throw failure();
    if (binding) binding.rotate(next.fingerprint);
    else retired.add(issuer.fingerprint);
    issuer=next;
  };
  server.maxConnections=32;
  server.setTimeout(10000);
  return server;
}

// The inventory, CA, and client identity are issuer configuration. Only
// the signed envelope comes from the rollout. Never redirect or pool sockets.
export function createGrantDelivery({key,cert,ca,targets}) {
  if (!key || !cert || !ca || !(targets instanceof Map) || !targets.size || targets.size>256) throw failure();
  const inventory=new Map(),pins=new Set();
  for (const [id,{hostname,port,serverCert}] of targets) {
    const fingerprint=pin(serverCert);
    if (pins.has(fingerprint) || typeof hostname!=="string" || !hostname ||
        !Number.isInteger(port) || port<1 || port>65535) throw failure();
    pins.add(fingerprint);
    inventory.set(id,{hostname,port,fingerprint});
  }
  const deliver=async (id,envelope,signal)=>{
    const target=inventory.get(id);
    if (!target) throw failure();
    const body=Buffer.from(JSON.stringify(envelope));
    if (body.length>limit) throw failure();
    return new Promise((resolve,reject)=>{
      const req=request({key,cert,ca,agent:false,signal,method:"PUT",path,
        hostname:target.hostname,port:target.port,minVersion:"TLSv1.3",rejectUnauthorized:true,
        checkServerIdentity:(name,peer)=>checkServerIdentity(name,peer) ||
          (peer.fingerprint256===target.fingerprint ? undefined : failure()),
        headers:{"content-type":"application/json","content-length":body.length}},async res=>{
        try {
          if (res.statusCode!==200) throw failure();
          resolve(await json(res,1024));
        } catch { res.destroy(); reject(failure()); }
      });
      req.on("error",()=>reject(failure()));
      req.setTimeout(10000,()=>req.destroy());
      req.end(body);
    });
  };
  return {hosts:[...inventory.keys()],deliver};
}

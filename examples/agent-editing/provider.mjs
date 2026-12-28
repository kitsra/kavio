// Service contract for recordings already catalogued by digest. Never send
// local paths or media. The default exercise uses a temporary loopback server.
import { createServer } from "node:http";
import { once } from "node:events";

export function hostedProvider(endpoint, version, token) {
  const url = new URL(endpoint);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
    throw new Error("Use HTTPS or the loopback fixture.");
  return { id:"catalogue", version, async diarize({ sha256, duration }) {
    const response = await fetch(url, { method:"POST", redirect:"error", signal:AbortSignal.timeout(10000),
      headers:{ "Content-Type":"application/json", ...(token && { Authorization:"Bearer " + token }) },
      body:JSON.stringify({ sha256, duration }) });
    if (!response.ok) throw new Error("Speaker service returned HTTP " + response.status);
    return (await response.json()).turns;
  } };
}

export async function localProvider(work) {
  const server = createServer(async (req,res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const valid = req.method === "POST" && /^\{"sha256":"[a-f0-9]{64}","duration":2\}$/.test(body);
    res.writeHead(valid ? 200 : 400, { "Content-Type":"application/json" });
    res.end(JSON.stringify({ turns:[{speaker:"narrator",start:0,end:2}] }));
  });
  server.listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    return await work(hostedProvider("http://127.0.0.1:" + server.address().port,"offline-v1"));
  } finally { server.close(); server.closeAllConnections(); }
}

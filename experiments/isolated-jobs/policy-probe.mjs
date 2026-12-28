// Test-only supervisor. Control messages arrive on stdin, never over HTTP.
import { createPublicKey } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { Agent, createServer, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createManagedJobHandler } from "./handler.mjs";
import { openQueue } from "./queue.mjs";

const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const {keys,issuer,audience,start}=JSON.parse((await lines.next()).value);
const publicKey=createPublicKey(issuer);
const dir=mkdtempSync(join(tmpdir(),"grant-probe-"));
const agent=new Agent({keepAlive:true,maxSockets:1});
let time=start, queue, service, id, duringRun;
function restart() {
  queue?.close();
  queue=openQueue(join(dir,"state.db"),async input=>{
    for (const update of duringRun) service.install(update);
    return input.media;
  });
  service=createManagedJobHandler(queue,{publicKey,audience,now:()=>time});
  id=queue.tenantScope("first").submit("rotation",{ranges:[[0,1]],media:Buffer.from("source")}).id;
  return service.status();
}
const server=createServer({...keys.server,requestCert:true,rejectUnauthorized:true},async (req,res)=>{
  const response=await service.handle(new Request("https://local.invalid"+req.url,{
    method:req.method,headers:req.headers
  }),req.socket);
  res.writeHead(response.status);
  res.end(Buffer.from(await response.arrayBuffer()));
});
function check(client,suffix="",updates=[]) {
  duringRun=updates;
  return new Promise((resolve,reject)=>{
    const req=request({...keys[client],host:"127.0.0.1",port:server.address().port,agent,
      path:"/jobs/"+id+suffix,method:suffix==="/run"?"POST":"GET"},res=>{
      res.on("error",reject);
      res.on("end",()=>resolve({status:res.statusCode,reused:req.reusedSocket}));
      res.resume();
    });
    req.on("error",reject);
    req.end();
  });
}
try {
  restart();
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  console.log(JSON.stringify({os:process.platform,arch:process.arch,node:process.version}));
  for await (const line of lines) {
    const cmd=JSON.parse(line);
    if (cmd.time!==undefined) time=cmd.time;
    try {
      const result=cmd.restart ? restart() : cmd.install ? service.install(cmd.install) :
        cmd.client ? await check(cmd.client,cmd.suffix,cmd.updates) : service.status();
      console.log(JSON.stringify(result));
    } catch (error) {
      if (!["INVALID_POLICY","STALE_POLICY"].includes(error.code)) throw error;
      console.log(JSON.stringify({error:error.code}));
    }
  }
} finally {
  agent.destroy();
  server.close();
  queue?.close();
  rmSync(dir,{recursive:true,force:true});
}

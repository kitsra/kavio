// Feed benchmark tool requests through Claude Code's real MCP client.
// Only synthetic fixtures reach this loopback HTTP server. The transport itself never requests provider inference.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { hostLoop } from "./editor-host-loop.mjs";

function reply({res,body},id,tool,args) {
  const block=tool ? {type:"tool_use",id,name:tool,input:{}} : {type:"text",text:""};
  const delta=tool ? {type:"input_json_delta",partial_json:JSON.stringify(args)} : {type:"text_delta",text:"Verified"};
  const usage={input_tokens:1,output_tokens:1};
  const message={id:"msg_"+id,type:"message",role:"assistant",model:body.model,content:[],stop_reason:null,stop_sequence:null,usage};
  res.writeHead(200,{"content-type":"text/event-stream"});
  const send=(type,props)=>res.write("event: "+type+"\ndata: "+JSON.stringify({type,...props})+"\n\n");
  send("message_start",{message});
  send("content_block_start",{index:0,content_block:block});
  send("content_block_delta",{index:0,delta});
  send("content_block_stop",{index:0});
  send("message_delta",{delta:{stop_reason:tool?"tool_use":"end_turn",stop_sequence:null},usage});
  send("message_stop",{});
  res.end();
}

export async function claudeTransport({options,media,empty,server,required,exercise=(media,invoke)=>hostLoop(media,invoke),chromium,cache,briefs}) {
  const config = {mcpServers:Object.fromEntries(["kavio","limited"].map(name=>[name,{
    command:process.execPath,args:[server],env:{KAVIO_EDIT_ROOT:media,...(cache?{KAVIO_EDIT_CACHE:cache,KAVIO_CHROMIUM_PATH:chromium}:{}),...(name==="limited"?{PATH:empty}:{})}
  }]))};
  const allowed = ["doctor_edit","ingest_edit","inspect_edit","identify_edit","plan_edit","apply_edit","render_edit",
    "audit_edit_export","storyboard_edit","convert_subtitles","convert_otio","create_video_proxy"].map(tool=>"mcp__kavio__"+tool);
  if (cache) allowed.push(...["audit_edit","edit_history","commit_edit","checkout_edit","select_excerpts"].map(tool=>"mcp__kavio__"+tool));
  allowed.push("mcp__limited__doctor_edit","mcp__limited__render_edit");
  const key=randomUUID();
  let next=Promise.withResolvers();
  const api=createServer(async(req,res)=>{
    if (req.headers["x-api-key"]!==key) {
      res.writeHead(403).end();
      return;
    }
    try {
      assert.equal(req.method,"POST");
      assert.equal(req.url.split("?")[0],"/v1/messages");
      let text="";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        text+=chunk;
        assert.ok(text.length<4*1024*1024);
      }
      const body=JSON.parse(text);
      assert.equal(body.stream,true);
      next.resolve({res,body});
    } catch (error) {
      res.writeHead(400).end();
      next.reject(error);
    }
  });
  api.listen(0,"127.0.0.1");
  await once(api,"listening");
  const child=spawn("claude",["--bare","--print","--verbose","--no-session-persistence",
    "--input-format","stream-json","--output-format","stream-json","--strict-mcp-config",
    "--mcp-config",JSON.stringify(config),"--tools","","--allowedTools",...allowed],
    {...options,stdio:["pipe","pipe","ignore"],env:{...options.env,ANTHROPIC_API_KEY:key,
      ANTHROPIC_BASE_URL:"http://127.0.0.1:"+api.address().port}});
  const exit=once(child,"exit");
  const timer=setTimeout(()=>child.kill("SIGKILL"),briefs?480000:cache?300000:90000);
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const send=message=>child.stdin.write(JSON.stringify(message)+"\n");
  async function receive(type) {
    for (;;) {
      const line=await lines.next();
      if (line.done) throw Error("Claude Code stopped before "+type);
      const m=JSON.parse(line.value);
      if (m.type===type) return m;
      if (m.type==="result" || m.type==="control_request") throw Error("Unexpected Claude Code "+m.type);
    }
  }
  let sequence=0;
  async function control(subtype) {
    const id=String(++sequence);
    send({type:"control_request",request_id:id,request:{subtype}});
    const {response}=await receive("control_response");
    assert.equal(response.request_id,id);
    assert.equal(response.subtype,"success");
    return response.response;
  }
  const input=async()=>{
    const result=await Promise.race([next.promise,exit.then(()=>{throw Error("Claude stopped before local request");})]);
    next=Promise.withResolvers();
    return result;
  };
  try {
    await control("initialize");
    let servers;
    for (let attempt=0;attempt<60;attempt++) {
      servers=(await control("mcp_status")).mcpServers;
      if (servers.length===2 && servers.every(s=>s.status==="connected" && s.tools?.length)) break;
      await delay(150);
    }
    assert.equal(servers.length,2);
    for (const host of servers) {
      assert.equal(host.status,"connected");
      for (const tool of required) assert.ok(host.tools.some(t=>t.name===tool),"Claude missing "+tool);
    }
    const turn=async content=>{
      send({type:"user",message:{role:"user",content}});
      return input();
    };
    const finish=async request=>{
      reply(request,"end"+(++sequence));
      assert.equal((await receive("result")).subtype,"success");
    };
    const names=servers.find(s=>s.name==="kavio").tools.map(t=>t.name).sort();
    let request=await turn(briefs?.[0]??"Fixture 1. Check readiness and remove the first half second.");
    let second=false;
    const loop=await exercise(media,async(tool,args,limited,turnIndex)=>{
      if (!second && turnIndex===1) {
        await finish(request);
        request=await turn(briefs?.[1]??"Fixture 2. Restore the opening and trim the final half second instead.");
        second=true;
      }
      const name="mcp__"+(limited?"limited":"kavio")+"__"+tool;
      assert.ok(allowed.includes(name) && request.body.tools.some(t=>t.name===name),"Missing tool "+name);
      const id="toolu_fixture"+(++sequence);
      reply(request,id,name,args);
      request=await input();
      const result=request.body.messages.at(-1).content.find(item=>item.tool_use_id===id);
      assert.equal(result?.type,"tool_result","Missing result for "+name);
      // Claude flattens MCP error blocks to text while preserving is_error.
      if (result.is_error && typeof result.content==="string")
        return {content:[{type:"text",text:result.content}],isError:true};
      assert.ok(Array.isArray(result.content),"Unexpected result for "+name);
      return {content:result.content,isError:result.is_error};
    },names);
    if (loop.prediction?.status!=="failed") assert.ok(second);
    await finish(request);
    return {tools:names.length,names,discovery:"passed",loop};
  } finally {
    child.stdin.end();
    if (child.exitCode===null && child.signalCode===null) child.kill();
    api.closeAllConnections();
    api.close();
    await exit;
    clearTimeout(timer);
  }
}

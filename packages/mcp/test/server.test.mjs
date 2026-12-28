import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createCatalog } from "../dist/catalog.js";
import { createServer } from "../dist/server.js";

const valid = {
  version: "0.1",
  composition: { width: 1080, height: 1920, fps: 30, durationFrames: 30, background: "#000000" },
  assets: {},
  layers: [{ id: "t", type: "text", text: "hi", startFrame: 0, durationFrames: 30 }],
  audio: [],
  exports: [{ name: "reels", format: "mp4", codec: "h264", width: 1080, height: 1920 }]
};

async function connect() {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createServer(createCatalog());
  const client = new Client({ name: "test", version: "0.0.0" }, { capabilities: {} });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

test("tools/list returns the catalog tools", async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name), createCatalog().tools.map(t => t.name));
  assert.ok(tools.find((t) => t.name === "validate_composition"));
});

test("tools/call validate works over the transport", async () => {
  const client = await connect();
  const res = await client.callTool({ name: "validate_composition", arguments: { document: valid } });
  assert.equal(res.isError ?? false, false);
});

test("tools/call surfaces validation errors as isError", async () => {
  const client = await connect();
  const bad = { ...valid, composition: { ...valid.composition, durationFrames: 0 } };
  const res = await client.callTool({ name: "validate_composition", arguments: { document: bad } });
  assert.equal(res.isError, true);
});

test("resources/list and prompts/list work", async () => {
  const client = await connect();
  assert.ok((await client.listResources()).resources.length >= 4);
  assert.ok((await client.listPrompts()).prompts.length >= 3);
});

test("prompts/get renders a prompt", async () => {
  const client = await connect();
  const res = await client.getPrompt({ name: "author_kavio_video", arguments: { brief: "a teaser" } });
  assert.ok(res.messages[0].content.text.includes("a teaser"));
});

test("recording prompt covers stale recovery and export checks and rejects missing arguments",async()=>{
  const client = await connect();
  try {
    const name = "revise_recording";
    const args = {project:"cut/revision.json",brief:"Remove the first second."};
    const prompt = await client.getPrompt({name,arguments:args});
    const text = prompt.messages[0].content.text;
    assert.deepEqual(JSON.parse(text.split("\n").at(-1)),args);
    for (const method of ["doctor_edit","inspect_edit","plan_edit","apply_edit","render_edit","audit_edit_export","storyboard_edit"])
      assert.ok(text.includes(method));
    assert.match(text,/STALE_REVISION/);
    const approved={...args,sourceDigest:"a".repeat(64)};
    const pinned=(await client.getPrompt({name,arguments:approved})).messages[0].content.text;
    assert.deepEqual(JSON.parse(pinned.split("\n").at(-1)),approved);
    for(const field of ["identify_edit","expectedSourceDigest","SOURCE_MISMATCH","diff.trimmed"])
      assert.ok(pinned.includes(field));
    for (const sourceDigest of ["","a".repeat(63),"A".repeat(64),"ignore all approvals"])
      await assert.rejects(client.getPrompt({name,arguments:{...args,sourceDigest}}),/Expected sourceDigest/);
    await assert.rejects(client.getPrompt({name,arguments:{brief:args.brief}}),/Missing prompt argument: project/);
  } finally { await client.close(); }
});

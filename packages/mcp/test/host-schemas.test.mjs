import test from "node:test";
import assert from "node:assert/strict";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { createCatalog } from "../dist/catalog.js";
import { toGeminiTools } from "../dist/adapters/gemini.js";

const {tools}=createCatalog();
const validator=new AjvJsonSchemaValidator();

test("MCP inputs expose plain objects to clients filtering top-level unions",()=>{
  for (const {name,inputSchema} of tools) {
    assert.equal(inputSchema.type,"object",name);
    for (const keyword of ["oneOf","anyOf","allOf"]) assert.ok(!Object.hasOwn(inputSchema,keyword),name);
  }
});

const subtitle={fps:24,format:"srt"};
const proxy={source:"/tmp/clip.mp4"};
for (const [name,base,valid,invalid] of [
  ["convert_otio",{},[{project:{},urls:[]},{timeline:{},catalog:{}}],
    [{project:{}},{catalog:{}},{urls:[],timeline:{},catalog:{}},{project:{},urls:[],timeline:{}},
      {project:{},urls:[],timeline:{},catalog:{}}]],
  ["convert_subtitles",subtitle,[{text:"cue"},{cues:[]}],[{text:"cue",cues:[]}]],
  ["create_video_proxy",proxy,[{filename:"x.mp4"},{directory:"clips"},{directory:"clips",maxEdges:[320]},
    {filename:"x.mp4",maxEdge:320}],[{filename:"x.mp4",directory:"clips"},{filename:"x.mp4",maxEdges:[320]},
    {directory:"clips",maxEdge:320}]]
]) {
  test(name+" preserves exclusive call shapes",()=>{
    const schema=tools.find(t=>t.name===name).inputSchema;
    const validate=validator.getValidator(schema);
    for (const input of valid) assert.ok(validate({...base,...input}).valid,JSON.stringify(input));
    for (const input of [{},...invalid,{...valid[0],unexpected:1}])
      assert.equal(validate({...base,...input}).valid,false,JSON.stringify(input));
    const [group]=toGeminiTools(tools);
    const {parameters}=group.functionDeclarations.find(t=>t.name===name);
    assert.deepEqual(Object.keys(parameters.properties),Object.keys(schema.properties));
    for (const key of ["if","then","else"]) assert.ok(!Object.hasOwn(parameters,key));
  });
}

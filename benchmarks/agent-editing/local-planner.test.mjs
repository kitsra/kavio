import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePlanner } from "./local-planner.mjs";

test("scripted planner verifies the source clock through the last frame and restored opening",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async()=>{
    const report = await evaluatePlanner({
      metadata:{name:"scripted"},
      async predict(messages) {
        const {inspection,previous} = JSON.parse(messages[1].content);
        const id = inspection.scenes[0].id;
        const operation = previous ? {op:"set_scene_range",id,start:0,end:2.25}
          : {op:"trim_scene",id,start:0.25,end:3};
        return {calls:[{function:{name:"plan_edit",arguments:{operations:[operation]}}}]};
      }
    },"alternate");
    assert.deepEqual(report.results.map(r=>[r.status,r.sourceFrames]),[
      ["passed",[6,71]],["passed",[0,53]]
    ]);
  });

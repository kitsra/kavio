import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePlanner } from "../../../benchmarks/agent-editing/local-planner.mjs";

const enabled={skip:process.env.KAVIO_EDITOR_E2E!=="1"};
function predictor(second) {
  let index=0;
  return {metadata:{name:"scripted-test"},async predict(messages,tools) {
    assert.equal(tools.length,1);
    const {inspection}=JSON.parse(messages[1].content);
    assert.ok(!("revision" in inspection));
    const id=inspection.scenes[0].id;
    assert.deepEqual(tools[0].function.parameters.properties.operations.items.properties.id.enum,[id]);
    assert.doesNotMatch(JSON.stringify(messages),/[0-9a-f]{64}/);
    const operations=index++===0 ? [{op:"trim_scene",id,start:0.5,end:3}] : second(id);
    return {calls:[{function:{name:"plan_edit",arguments:{operations}}}]};
  }};
}
test("a real render verifies the first cut and restored opening frame by frame",enabled,async()=>{
  const results=(await evaluatePlanner(predictor(id=>[{op:"slip_scene",id,deltaFrames:-12}]))).results;
  assert.deepEqual(results.map(r=>r.status),["passed","passed"]);
  assert.deepEqual(results.map(r=>r.sourceFrames),[[12,71],[0,59]]);
});
test("the planner benchmark rejects a same-length output with the wrong source interval",enabled,async()=>{
  const results=(await evaluatePlanner(predictor(()=>[{op:"set_captions",enabled:false}]))).results;
  assert.equal(results[0].status,"passed");
  assert.equal(results[1].plannedFrames,60);
  assert.equal(results[1].stage,"decode");
  assert.equal(results[1].status,"failed");
});
test("a malformed prediction cannot invoke other tools and remains in the denominator",enabled,async()=>{
  const report=await evaluatePlanner({metadata:{},predict:async()=>({calls:[{function:{name:"render_edit",arguments:{}}}]})});
  assert.deepEqual(report.results.map(r=>r.status),["failed","blocked-by-first-turn"]);
  assert.deepEqual(report.results[0].tools,["inspect_edit"]);
});
test("one invalid trim can be repaired from the public validation message",enabled,async()=>{
  const model=predictor(id=>[{op:"slip_scene",id,deltaFrames:-12}]);
  const predict=model.predict;
  let attempt=0;
  model.predict=async(messages,tools)=>{
    if (++attempt===2) {
      const id=JSON.parse(messages[1].content).inspection.scenes[0].id;
      return {calls:[{function:{name:"plan_edit",arguments:{operations:[{op:"trim_scene",id,start:0,end:2.5}]}}}]};
    }
    if (attempt===3) {
      const feedback=JSON.parse(messages[2].content);
      assert.match(feedback.validation,/slip_scene/);
      assert.deepEqual(Object.keys(feedback).sort(),["rejected","request","validation"]);
    }
    return predict(messages,tools);
  };
  const report=await evaluatePlanner(model);
  const retry=report.results[1];
  assert.equal(retry.status,"passed");
  assert.equal(retry.attempts[0].code,"INVALID_EDIT");
  assert.equal(retry.attempts.length,2);
  assert.equal(retry.retries,1);
});
test("alternate revision uses the original timing without disclosing paths or revision tokens",enabled,async()=>{
  const results=(await evaluatePlanner({metadata:{name:"scripted-alternate"},async predict(messages) {
    const {previous,inspection}=JSON.parse(messages[1].content);
    if (previous) {
      assert.equal(previous.inspection.scenes[0].start,0);
      assert.equal(inspection.scenes[0].start,0.25);
      assert.equal(previous.inspection.revision,undefined);
      assert.ok(!JSON.stringify(messages).includes("input.mp4"));
    }
    const id=inspection.scenes[0].id;
    const op=previous ? {op:"set_scene_range",id,start:0,end:2.25} : {op:"trim_scene",id,start:0.25,end:3};
    return {calls:[{function:{name:"plan_edit",arguments:{operations:[op]}}}]};
  }},"alternate")).results;
  assert.deepEqual(results.map(r=>r.sourceFrames),[[6,71],[0,53]]);
});

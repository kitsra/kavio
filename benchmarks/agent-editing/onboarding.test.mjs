import test from "node:test";
import assert from "node:assert/strict";
import { onboarding } from "./onboarding.mjs";

const row=(slot,firstEditSeconds,revisionVerified=false,rescued=false)=>({
  slot,installed:firstEditSeconds!==null,firstEditSeconds,revisionVerified,rescued
});
const cohort=(...attempts)=>({version:1,slots:attempts.length,attempts});
test("first attempts keep failures and assisted sessions in the denominator",()=>{
  const result=onboarding(cohort(row(1,null),{...row(2,null),installed:true},
    row(3,500,true,true),row(4,240,true),row(5,120)));
  assert.deepEqual(result,{version:1,slots:5,installed:4,exported:3,revised:2,independent:1,rescued:1,
    installRate:0.8,completionRate:0.2,rescueRate:0.2,
    unassistedFirstEditSeconds:{count:2,median:180,p90:240}});
});
test("no success has undefined latency, small samples use nearest rank p90",()=>{
  assert.deepEqual(onboarding(cohort(row(1,null))).unassistedFirstEditSeconds,{count:0,median:null,p90:null});
  const ten=Array.from({length:10},(_,i)=>row(i+1,10-i,true));
  assert.deepEqual(onboarding(cohort(...ten)).unassistedFirstEditSeconds,{count:10,median:5.5,p90:9});
});
test("incomplete or duplicated cohorts, extra data and impossible outcomes fail",()=>{
  for (const input of [cohort(),{...cohort(row(1,null)),slots:2},cohort(row(1,1),row(1,2)),
    cohort(row(2,12)),cohort({...row(1,30),email:"private"}),cohort(row(1,null,true)),
    cohort(row(1,0)),cohort({...row(1,20),installed:false}),cohort(row(1,NaN))])
    assert.throws(()=>onboarding(input),/incomplete/);
});

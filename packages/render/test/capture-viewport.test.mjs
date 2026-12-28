import test from "node:test";
import assert from "node:assert/strict";
import { PlaywrightSession } from "../dist/playwright-driver.js";

// The driver reads the PNG header only. Give it a view with a nonzero offset.
function header(width,height) {
  const bytes=Buffer.alloc(32).subarray(8);
  bytes.write("89504e470d0a1a0a0000000d49484452",0,"hex");
  bytes.writeUInt32BE(width,16);
  bytes.writeUInt32BE(height,20);
  return bytes;
}

test("a backing-surface mismatch switches only that page to viewport screenshots",async t=>{
  const calls=[];
  const session=new PlaywrightSession({},async()=>({
    version:()=>"stub",
    async close(){},
    async newContext({viewport,deviceScaleFactor}) {
      const expected=header(viewport.width*deviceScaleFactor,viewport.height*deviceScaleFactor);
      return {
        async close(){},
        async newPage(){return {
          async goto(){},async waitForFunction(){},async evaluate(){},async close(){},
          async screenshot({omitBackground}) {
            calls.push("viewport");
            assert.equal(omitBackground,true);
            return deviceScaleFactor===3 ? header(1000,576) : expected;
          }
        };},
        async newCDPSession(){return {async send(method) {
          if (method==="Page.captureScreenshot") {
            calls.push("raw");
            return {data:(deviceScaleFactor!==2?header(1000,576):expected).toString("base64")};
          }
        }};}
      };
    }
  }));
  t.after(()=>session.close());
  for (const scale of [1,2,3]) {
    const driver=session.createDriver();
    try {
      await driver.open({version:"0.1",composition:{width:160,height:90,fps:24,durationFrames:2},
        assets:{},layers:[],exports:[{name:"test",format:"mp4",width:160,height:90,fps:24}]},
        {viewport:{width:160,height:90,deviceScaleFactor:scale}});
      if (scale===3) {
        await assert.rejects(driver.renderFrame(0),{code:"RENDER_FRAME_FAILED",message:/viewport/});
        continue;
      }
      for (const frame of [0,1]) assert.deepEqual((await driver.renderFrame(frame)).bytes,header(160*scale,90*scale));
    } finally { await driver.close(); }
  }
  assert.deepEqual(calls,["raw","viewport","viewport","raw","raw","raw","viewport"]);
});

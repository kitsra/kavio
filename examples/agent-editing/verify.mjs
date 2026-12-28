import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join,resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { inspectEdit } from "../../packages/render/editor/index.mjs";
const { chromium } = createRequire(new URL("../../packages/render/package.json",import.meta.url))("playwright");
const root = resolve(process.argv[2]);
const read = async name => JSON.parse(await readFile(join(root,name),"utf8"));
const catalogue = await read("catalogue.json");
assert.equal(catalogue.length,20);
const url = pathToFileURL(join(root,"index.html")).href;
const browser = await chromium.launch({executablePath:process.env.KAVIO_CHROMIUM_PATH});
try {
  for (const width of [1340,390]) {
    const page = await browser.newPage({viewport:{width,height:840}});
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror",error => errors.push(error.message));
    page.on("requestfailed",request => {
      if (!/ABORTED/.test(request.failure()?.errorText ?? "")) errors.push(request.url());
    });
    await page.goto(url);
    const check = async row => {
      await page.getByRole("heading",{name:row.title,exact:true}).waitFor();
      await page.waitForFunction(() => document.querySelector("video").readyState >= 1);
      assert.equal(await page.locator("#error").isVisible(),false);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      assert.equal(await page.locator("#frames button").count(),row.shots.length);
      assert.equal(await page.locator("#project").getAttribute("download"),row.id+".json");
      assert.equal(inspectEdit(await read(row.id+".json")).revision,row.revision);
    };
    await check(catalogue[0]);
    if (width > 740) {
      const field=page.getByRole("searchbox");
      await field.fill("nonsense!");
      await page.getByText("No matches.",{exact:false}).waitFor();
      await field.fill("follow-up");
      assert.equal(await page.getByRole("navigation").getByRole("link").count(),1);
      await field.press("Tab");
      await page.keyboard.press("Enter");
      await check(catalogue[1]);
      await field.fill("");
      await page.goBack();
      await check(catalogue[0]);
      for (const row of catalogue.slice(1)) {
        await page.getByRole("navigation").getByText(row.title,{exact:false}).click();
        await check(row);
      }
    } else {
      await page.getByRole("combobox").selectOption("02");
      await check(catalogue[1]);
    }
    await page.goto(url+"#02");
    await check(catalogue[1]);
    await page.getByRole("button",{name:"Coast at frame 20"}).click();
    await page.getByText("Frame 20 / 79",{exact:true}).waitFor();
    await page.getByRole("button",{name:"Frame 19",exact:true}).click();
    await page.getByText("Frame 19 / 79",{exact:true}).waitFor();
    await page.getByText("Request and source ranges").click();
    assert.ok((await page.locator("pre").innerText()).includes("add_lower_third"));
    const operation = page.waitForEvent("download");
    await page.getByText("Download request JSON").click();
    assert.deepEqual(JSON.parse(await readFile(await (await operation).path(),"utf8")),catalogue[1].request);
    const downloaded = page.waitForEvent("download");
    await page.getByText("Project JSON").click();
    const saved = JSON.parse(await readFile(await (await downloaded).path(),"utf8"));
    assert.equal(inspectEdit(saved).revision,catalogue[1].revision);
    await page.getByText("Open in editor",{exact:false}).click();
    await page.locator("#stage").waitFor();
    assert.equal(await page.locator(".scene").count(),3);
    await page.waitForFunction(()=>document.querySelector("video").readyState >= 1);
    assert.deepEqual(errors,[]);
    await page.close();
    console.log("Passed viewer and project handoff at "+width+"px");
  }
} finally { await browser.close(); }

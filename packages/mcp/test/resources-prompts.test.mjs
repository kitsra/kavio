import assert from "node:assert/strict";
import test from "node:test";
import { resources } from "../dist/resources.js";
import { prompts } from "../dist/prompts.js";

test("schema resource is valid JSON describing composition", () => {
  const r = resources.find((x) => x.uri === "kavio://schema/0.1.json");
  assert.ok(r);
  const parsed = JSON.parse(r.read());
  assert.ok(parsed.properties?.version || parsed.$defs || parsed.type, "exposes the composition schema");
});

test("presets resource lists builder social presets", () => {
  const r = resources.find((x) => x.uri === "kavio://presets.json");
  const presets = JSON.parse(r.read());
  assert.equal(presets.length, 7);
  assert.deepEqual(
    presets.map((preset) => preset.id),
    [
      "instagram-reels",
      "tiktok",
      "youtube-shorts",
      "facebook-reels",
      "instagram-feed-portrait",
      "square-feed",
      "landscape-feed"
    ]
  );
});

test("basic example resource is a valid-looking composition", () => {
  const r = resources.find((x) => x.uri === "kavio://examples/basic.json");
  const doc = JSON.parse(r.read());
  assert.equal(doc.version, "0.1");
  assert.ok(Array.isArray(doc.layers));
});

test("enums resource is valid JSON", () => {
  const r = resources.find((x) => x.uri === "kavio://enums.json");
  assert.ok(JSON.parse(r.read()).layerType.length >= 1);
  assert.ok(JSON.parse(r.read()).easing.includes("hold"));
});

test("motion support resource exposes transition support and budgets", () => {
  const r = resources.find((x) => x.uri === "kavio://motion-support.json");
  const support = JSON.parse(r.read());
  assert.equal(support.transitions.fade.browserPreview, "stable");
  assert.equal(support.transitions.blurDissolve.opaqueVideoRender, "stable");
  assert.equal(support.transitions.cameraWhip.browserPreview, "stable");
  assert.equal(support.transitions.wipe.nativeRender, "stable");
  assert.equal(support.transitions.iris.nativeRender, "stable");
  assert.equal(support.transitions.blurDissolve.nativeRender, "stable");
  assert.equal(support.transitions.letterboxReveal.nativeRender, "stable");
  assert.equal(support.transitions.diagonalWipe.nativeRender, "stable");
  assert.equal(support.transitions.grayscaleDissolve.browserPreview, "stable");
  assert.equal(support.transitions.barWipe.nativeRender, "stable");
  assert.equal(support.transitions.cameraWhip.nativeRender, "unsupported");
  assert.equal(support.transitionSeries.coreEvaluation, "stable");
  assert.equal(support.transitionSeries.browserPreview, "stable");
  assert.equal(support.transitionSeries.opaqueVideoRender, "stable");
  assert.equal(support.effects.blur.opaqueVideoRender, "experimental");
  assert.equal(support.effects.tint.rustCpu, "experimental");
  assert.deepEqual(support.nativePrototype.subjectCrop.static, ["software","software-prefetch","videotoolbox"]);
  assert.deepEqual(support.nativePrototype.subjectCrop.animated,["software","software-prefetch","videotoolbox"]);
  assert.equal(support.nativePrototype.subjectCrop.maxSamples,8192);
  assert.deepEqual(support.nativePrototype.naturalSize.videoDecoders, ["software", "software-prefetch", "videotoolbox"]);
  const vt=support.nativePrototype.videoToolboxInputSupport;
  assert.deepEqual(vt.displayRotationDegrees,[0,90,180,270]);
  assert.equal(vt.reflectedDisplayMatrix,false);
  assert.equal(vt.requiresMatchingConstantFrameRate,false);
  assert.equal(vt.variableFrameRate,true);
  assert.equal(vt.sampleSelection,"active-at-output-timestamp");
  assert.equal(vt.standalone.hevc.bitDepth,8);
  assert.deepEqual(vt.standalone.hevc.transfer,["bt709","iec61966-2-1"]);
  assert.equal(vt.standalone.reorderedFrames,"bounded");
  assert.equal(vt.standalone.maxExtraReorderSurfacesPerLayer,3);
  assert.equal(vt.standalone.reorderBudgetBytes,96*1024*1024);
  assert.equal(vt.sharedMetal.reorderedFrames,"bounded");
  assert.equal(vt.standalone.trimmedLoops,true);
  assert.equal(vt.sharedMetal.trimmedLoops,true);
  assert.equal(vt.sharedMetal.maxLoopFrames,120);
  assert.equal(vt.sharedMetal.loopCacheBytes,128*1024*1024);
  assert.equal(vt.standalone.reverse,true);
  assert.equal(vt.standalone.reverseWindowBytes,128*1024*1024);
  assert.equal(vt.sharedMetal.reverse,false);
  assert.deepEqual(vt.fit,["cover","fill","contain","none"]);
  assert.ok(support.nativePrototype.blendModes.includes("hard-light"));
  assert.ok(support.nativePrototype.rectangles.includes("radial gradient"));
  assert.equal(support.nativePrototype.fontFallback.maxFaces,16);
  assert.equal(support.nativePrototype.fontFallback.selection,"first-common-face");
  assert.deepEqual(support.nativePrototype.textGradient.kinds, ["linear", "radial"]);
  assert.equal(support.nativePrototype.textLayout.explicitBreaks,true);
  assert.equal(support.nativePrototype.textLayout.positiveLineClamp,true);
  assert.equal(support.nativePrototype.textLayout.captionCharacterLimit,true);
  assert.deepEqual(support.nativePrototype.textLayout.directions, ["ltr", "rtl"]);
  assert.ok(support.nativePrototype.layers.includes("circle"));
  assert.equal(support.nativePrototype.circle.radius, "derived");
  assert.ok(support.nativePrototype.captionSafeAreas.includes("bottom"));
  assert.ok(support.nativePrototype.metalReveals.includes("tiles"));
  for (const kind of ["scramble","cascade","trackingIn","highlightSweep"])
    assert.deepEqual(support.nativePrototype.textMotion[kind], ["char","word","line","none"]);
  assert.equal(support.nativePrototype.fragmentPaint.maxSimultaneous,128);
  assert.deepEqual(support.nativePrototype.fragmentPaint.sweepColors,["hex","rgb()","rgba()","transparent"]);
  assert.deepEqual(support.nativePrototype.audioAutomation.pan, [-1,1]);
  assert.deepEqual(support.nativePrototype.subtitleFiles.formats, ["srt","vtt"]);
  assert.deepEqual(support.nativePrototype.textMotion.typeOn, ["char","word","line","none"]);
  assert.equal(support.effects.blur.metal, "experimental");
  assert.equal(support.nativePrototype.metalBlur.maxScratchBytes, 256 * 1024 * 1024);
  assert.equal(support.effects.blur.nativeRender, "experimental");
  for (const effect of ["brightness","contrast","saturate","tint"])
    assert.equal(support.effects[effect].metal, "experimental");
  assert.deepEqual(support.masks.shape.stable, ["rect", "circle", "diamond"]);
  for (const kind of ["shape", "asset", "procedural"]) assert.equal(support.masks[kind].pngSequenceRender, "experimental");
  assert.equal(support.masks.shape.nativeRender, "experimental");
  assert.equal(support.masks.asset.nativeRender, "experimental");
  assert.equal(support.masks.asset.unsupported.includes("video-luma"), true);
  assert.equal(support.masks.procedural.nativeRender, "experimental");
  assert.equal(support.masks.procedural.stable.includes("scanlines"), true);
  assert.equal(typeof support.performanceBudgets.maxBlurRadius, "number");
  assert.equal(typeof support.performanceBudgets.maxMaskedLayers, "number");
  assert.equal(typeof support.performanceBudgets.maxTextMotionFragments, "number");
  assert.equal(typeof support.performanceBudgets.maxProceduralMaskPixels, "number");
});

test("author prompt renders with a brief", () => {
  const p = prompts.find((x) => x.name === "author_kavio_video");
  assert.ok(p.render({ brief: "a 10s vertical promo" }).includes("10s vertical promo"));
});

test("repair prompt includes the error paths", () => {
  const p = prompts.find((x) => x.name === "repair_kavio_json");
  const text = p.render({ document: "{}", errors: JSON.stringify([{ code: "X", path: "layers[1].style.fontSize", message: "bad" }]) });
  assert.ok(text.includes("layers[1].style.fontSize"));
});

test("adapt prompt includes the platform", () => {
  const p = prompts.find((x) => x.name === "adapt_for_platform");
  assert.ok(p.render({ document: "{}", platform: "square" }).includes("square"));
});

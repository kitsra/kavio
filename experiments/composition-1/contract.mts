// Compile with --noEmit. The candidate must cross an explicit version boundary.
import { convert, type CandidateDocument } from "./migrate.mjs";
import { migrateComposition, type KavioDocument } from "../../packages/schema/dist/index.js";
declare const stable: KavioDocument;
const next: CandidateDocument = convert(stable,"1.0-rc.9").document;
const restored: KavioDocument = convert(next,"0.1").document;
migrateComposition(restored);
// @ts-expect-error Stable readers cannot consume a release candidate.
migrateComposition(next);
// @ts-expect-error A final 1.0 contract has not been approved.
convert(stable,"1.0");
const mixed: CandidateDocument = {...next,audioMix:"sum"};
const previous = convert(stable,"1.0-rc.3").document;
convert(previous,"1.0-rc.9");
convert(mixed,"0.1");
// @ts-expect-error The third candidate cannot declare an output mixing policy.
previous.audioMix = "sum";
// @ts-expect-error Earlier candidates must not gain the new field through shared types.
convert(stable,"1.0-rc.1").document.audioMix = "normalized";
const fourth = convert(stable,"1.0-rc.4").document;
fourth.audioMix = "sum";
const fourthLayer = fourth.layers[0]!;
if (fourthLayer.type==="shape") {
  // @ts-expect-error The fourth candidate supported only rectangles.
  fourthLayer.shape="circle";
}
if (fourthLayer.type==="text" && fourthLayer.style) {
  // @ts-expect-error Paragraph direction was added after the fourth candidate.
  fourthLayer.style.direction="rtl";
}
convert(fourth,"1.0-rc.9");
const fifth = convert(stable,"1.0-rc.5").document;
const fifthLayer = fifth.layers[0]!;
const gradient = {kind:"radial" as const,stops:[{offset:0,color:"#fff"},{offset:1,color:"#000"}]};
if (fifthLayer.type==="text" && fifthLayer.style) {
  fifthLayer.style.direction="rtl";
  // @ts-expect-error The fifth candidate lacks gradient text.
  fifthLayer.style.gradient=gradient;
}
next.exports[0]!.layerOverrides={title:{style:{gradient}}};
// @ts-expect-error The fifth candidate cannot add paint through a preset.
fifth.exports[0]!.layerOverrides={title:{style:{gradient}}};
// @ts-expect-error Paragraph direction also requires the fifth candidate in presets.
fourth.exports[0]!.layerOverrides={title:{style:{direction:"rtl"}}};
convert(fifth,"1.0-rc.9");
const sixth = convert(stable,"1.0-rc.6").document;
convert(sixth,"1.0-rc.9");
const matte = {source:{kind:"asset" as const,asset:"matte",mode:"luminance" as const}};
next.layers[0]!.mask=matte;
sixth.layers[0]!.mask={source:{kind:"asset",asset:"matte",mode:"alpha"}};
sixth.layers[0]!.mask={source:{kind:"shape",shape:"rect"}};
// @ts-expect-error Asset brightness is unavailable before the seventh candidate.
sixth.layers[0]!.mask=matte;
// @ts-expect-error Earlier readers must also reject the new source mode.
previous.layers[0]!.mask=matte;
const seventh = convert(stable,"1.0-rc.7").document;
seventh.layers[0]!.mask=matte;
seventh.layers[0]!.mask={source:{kind:"shape",shape:"rect" as const},invert:true};
next.layers[0]!.mask={...matte,invert:true};
// @ts-expect-error The seventh runtime rejected inverted asset masks.
seventh.layers[0]!.mask={...matte,invert:true};
// @ts-expect-error Earlier runtimes rejected inverted alpha assets too.
fifth.layers[0]!.mask={source:{kind:"asset",asset:"matte"},invert:true};
const eighth = convert(stable,"1.0-rc.8").document;
eighth.layers[0]!.mask={...matte,invert:true};
next.layers[0]!.keyframes={x:[{frame:0,value:1,easing:"hold"}]};
// @ts-expect-error The eighth candidate had no hold easing.
eighth.layers[0]!.keyframes={x:[{frame:0,value:1,easing:"hold"}]};
// @ts-expect-error Nested tween timing must also be readable by the target.
seventh.layers[0]!.keyframes={x:[{frame:0,value:1,timing:{type:"tween",durationFrames:3,easing:"hold"}}]};

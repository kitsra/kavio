// Each source is tested unchanged through stable readers before any local
// asset binding. Keep native eligibility explicit so a regression cannot skip it.
export const corpus = [
  ["valid-basic", "packages/schema/test/fixtures/valid-basic.json"],
  ["valid-masks", "packages/schema/test/fixtures/valid-masks.json"],
  ...["native-transitions", "native-renderer", "quote-card", "visual-fixtures/fixed-frame",
    "transition-series", "masks-text-motion", "motion-showcase", "video-pip",
    "basic-json", "kavio-promo/generated"].map(name => [name, "examples/"+name+"/composition.json"])
].map(([name,file]) => ({name,file,native:["native-transitions","native-renderer"].includes(name)}));

// Workspace-only qualification tool. Use the existing MCP SDK's provisioned
// draft-2020-12 validator without adding a dependency to the shipped runtime.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { migrateComposition } from "../../packages/schema/dist/index.js";
const mcp = createRequire(new URL("../../packages/mcp/package.json",import.meta.url));
const Ajv = createRequire(mcp.resolve("@modelcontextprotocol/sdk/server/index.js"))("ajv/dist/2020").default;
const load = name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const schemas = [load("../../packages/schema/schema/kavio-0.1.schema.json"),...[1,2,3,4,5,6,7,8,9].map(n=>load("kavio-1.0-rc."+n+".schema.json"))];
const ajv = new Ajv({strict:false,validateFormats:false});
const validators = new Map(schemas.map(schema=>[schema.properties.version.const,ajv.compile(schema)]));
function validate(document) {
  const validator = validators.get(document?.version);
  if (!validator) throw new RangeError("Unknown composition version");
  if (!validator(document)) throw Object.assign(new TypeError(ajv.errorsText(validator.errors)),{errors:validator.errors});
}

const priorLayout=new Set(["1.0-rc.1","1.0-rc.2","1.0-rc.3","1.0-rc.4"]);
function layoutFields(doc) {
  const fonts=new Set(Object.values(doc.assets).filter(a=>a.type==="font").map(a=>a.family.toLowerCase()));
  const paths=[],ink=[];
  function inspect(layer,path) {
    if (layer.style?.gradient!==undefined) ink.push(path+"/style/gradient");
    if (layer.shape==="circle") paths.push(path+"/shape");
    if (layer.style?.direction!==undefined) paths.push(path+"/style/direction");
    const family=layer.style?.fontFamily;
    // A legacy literal can itself contain a comma. Preserve exact registered names.
    if (family && /[,"']/.test(family) && !fonts.has(family.toLowerCase()))
      paths.push(path+"/style/fontFamily");
  }
  doc.layers.forEach((layer,i)=>inspect(layer,"/layers/"+i));
  for (const [i,preset] of doc.exports.entries())
    for (const [id,override] of Object.entries(preset.layerOverrides??{}))
      inspect(override,"/exports/"+i+"/layerOverrides/"+id.replaceAll("~","~0").replaceAll("/","~1"));
  return {paths,ink};
}

export function convert(input,target) {
  validate(input);
  const legacy = migrateComposition({...structuredClone(input),version:"0.1"});
  const {paths:layout,ink}=layoutFields(legacy);
  if (priorLayout.has(input.version) && layout.length)
    throw new TypeError("Unsupported layout in source candidate: "+layout.join(", "));
  const paths=priorLayout.has(target) ? layout : [];
  if (priorLayout.has(target) || target==="1.0-rc.5") paths.push(...ink);
  // The earlier schemas admitted a boolean invert flag, but their runtime
  // rejected it on asset masks. Check both sides of that semantic boundary.
  const priorMask = version => /^1\.0-rc\.[1-7]$/.test(version);
  if (/^1\.0-rc\.[1-8]$/.test(target)) {
    // Limit traversal to the typed animation trees. A prop or asset named
    // "easing" must not be interpreted as a timing decision.
    function held(value, path) {
      if (!value || typeof value!=="object") return;
      for (const [key,child] of Object.entries(value)) {
        const pointer=path+"/"+key.replaceAll("~","~0").replaceAll("/","~1");
        if (key==="easing" && child==="hold") paths.push(pointer);
        else held(child,pointer);
      }
    }
    held(legacy.layers,"/layers");
    held(legacy.tracks,"/tracks");
    legacy.exports.forEach((preset,i)=>held(preset.layerOverrides,"/exports/"+i+"/layerOverrides"));
  }
  for (const [i,layer] of legacy.layers.entries()) {
    if (layer.mask?.source.kind!=="asset") continue;
    const path="/layers/"+i+"/mask";
    if (layer.mask.invert && priorMask(input.version))
      throw new TypeError("Unsupported inverted image mask in source candidate: "+path+"/invert");
    if (priorMask(target)) {
      if (target!=="1.0-rc.7" && layer.mask.source.mode==="luminance") paths.push(path+"/source/mode");
      if (layer.mask.invert) paths.push(path+"/invert");
    }
  }
  if (legacy.audioMix!==undefined && ["1.0-rc.1","1.0-rc.2","1.0-rc.3"].includes(target))
    paths.push("/audioMix");
  if (target==="1.0-rc.1") {
    for (const [i,track] of (legacy.audio??[]).entries())
      if (track.volumeEnvelope!==undefined) paths.push("/audio/"+i+"/volumeEnvelope");
  }
  if (target==="1.0-rc.1" || target==="1.0-rc.2") {
    for (const [i,track] of (legacy.audio??[]).entries())
      if (track.pan!==undefined) paths.push("/audio/"+i+"/pan");
    for (const [name,asset] of Object.entries(legacy.assets))
      if (asset.type==="subtitle") paths.push("/assets/"+name.replaceAll("~","~0").replaceAll("/","~1"));
    for (const [i,layer] of legacy.layers.entries())
      for (const key of ["blendMode","gradient"])
        if (layer[key]!==undefined) paths.push("/layers/"+i+"/"+key);
  }
  if (paths.length) throw Object.assign(new RangeError("Cannot preserve "+paths.join(", ")+" in "+target),
    {code:"LOSSY_DOWNGRADE",paths});
  const document = {...legacy,version:target};
  validate(document);
  return {fromVersion:input.version,toVersion:target,changed:input.version!==target,losses:[],document};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [file,target] = process.argv.slice(2);
  if (!file || !target) throw Error("Usage: node experiments/composition-1/migrate.mjs FILE 0.1|1.0-rc.1|1.0-rc.2|1.0-rc.3|1.0-rc.4|1.0-rc.5|1.0-rc.6|1.0-rc.7|1.0-rc.8|1.0-rc.9");
  const result = convert(JSON.parse(readFileSync(file,"utf8")),target);
  console.log(JSON.stringify(result.document,null,2));
}

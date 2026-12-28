import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { fileURLToPath } from "node:url";

export async function render(publicDir, clips, outputLocation, browserExecutable, outDir) {
  const serveUrl = await bundle({ entryPoint: fileURLToPath(new URL("AgentCuts.jsx", import.meta.url)), publicDir, outDir });
  const options = { serveUrl, inputProps: { clips }, browserExecutable, logLevel: "error" };
  const composition = await selectComposition({ ...options, id: "Cuts" });
  await renderMedia({ ...options, composition, outputLocation, codec: "h264", audioCodec: "aac",
    pixelFormat: "yuv420p", crf: 18, concurrency: 2 });
}

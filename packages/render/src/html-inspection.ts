import { createHash } from "node:crypto";
import { validateComposition, type KavioDocument } from "@kitsra/kavio-schema";
import { applyExportPreset, collectCompositionResourceLimitInputs, collectResourceLimitViolations, resolveDocumentProps } from "@kitsra/kavio-core";
import { createLocalHtmlDriver, createTrustedLocalHtmlDriver, type TrustedHtmlTimelineOptions, type HtmlCompositionOptions } from "./html-composition.js";

import type { HtmlFinding } from "./html-layout.js";

interface InspectionSelection {
  preset?: string;
  frames?: readonly number[];
}

export async function inspectLocalHtml(document: KavioDocument, path: string, options: HtmlCompositionOptions & InspectionSelection = {}) {
  return inspectFrames(document, options, () => createLocalHtmlDriver(path, options));
}

/** Explicit SDK-only boundary for reviewed timeline code. The static inspector
 * never enables script execution based on fields in untrusted tool input. */
export async function inspectTrustedLocalHtml(document: KavioDocument, path: string, options: TrustedHtmlTimelineOptions & InspectionSelection) {
  return inspectFrames(document, options, () => createTrustedLocalHtmlDriver(path, options));
}

async function inspectFrames(document: KavioDocument, options: InspectionSelection, openDriver: () => ReturnType<typeof createLocalHtmlDriver>) {
  const resolution = resolveDocumentProps(document, {});
  if (!resolution.ok) throw new Error(resolution.errors.map(e => e.message).join(", "));
  const validation = validateComposition(resolution.value);
  if (!validation.ok) throw new Error(validation.errors.map(e => e.message).join(", "));
  const selected = options.preset ?? document.exports[0]?.name;
  if (!selected) throw new Error("Select an export preset.");
  const view = applyExportPreset(resolution.value, selected);
  const violations = collectResourceLimitViolations(collectCompositionResourceLimitInputs(view));
  if (violations.length) throw new Error(violations.map(e => e.message).join(", "));
  const n = view.composition.durationFrames;
  const frames = [...new Set(options.frames ?? [0, Math.floor(n / 2), n - 1])];
  if (!frames.length || frames.length > 12 || frames.some(f => !Number.isSafeInteger(f) || f < 0 || f >= n))
    throw new RangeError("Choose 1 to 12 in-range integer frames.");
  const driver = await openDriver();
  const findings: HtmlFinding[] = [];
  try {
    await driver.open(view);
    const hashes = new Map<number,string>();
    for (const frame of frames) {
      const shot = await driver.renderFrame(frame);
      hashes.set(frame,createHash("sha256").update(shot.bytes).digest("hex"));
      findings.push(...await driver.inspectHtmlLayout(frame));
    }
    // Repeat every requested frame after a different seek whenever possible.
    // Keep only hashes, even for twelve full-resolution 4K samples.
    for (const frame of frames) {
      const replay = await driver.renderFrame(frame);
      if (hashes.get(frame) !== createHash("sha256").update(replay.bytes).digest("hex")) {
        findings.push({frame,target:"body",code:"UNSTABLE_FRAME",hint:"The same frame changed after seeking. Check animation clocks, accumulated state and asset readiness."});
      }
    }
    return { preset:selected, frames, findings };
  } finally { await driver.close(); }
}

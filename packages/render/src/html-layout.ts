export interface HtmlFinding {
  frame: number;
  target: string;
  code: "OFF_CANVAS" | "CLIPPED_TEXT" | "INVISIBLE" | "LOW_CONTRAST" | "MISSING_KEYFRAMES" | "UNSTABLE_FRAME" | "SAMPLE_LIMIT";
  hint: string;
}

// Serialized into the existing offline browser page. Keep all helpers local.
export function inspectDom(frame: number): HtmlFinding[] {
  const findings: HtmlFinding[] = [];
  const nodes = document.body.querySelectorAll("*");
  const luminance = (color: string) => {
    const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
    if (!rgb) return undefined;
    const [r,g,b] = rgb.slice(1).map(v => {
      const c = Number(v) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const names = new Set<string>();
  const visited = new Set<CSSRuleList>();
  let remaining = 10000;
  function collect(rules: CSSRuleList, depth = 0) {
    if (visited.has(rules)) return;
    if (depth > 64 || rules.length > remaining) throw new Error("HTML inspection exceeded the CSS rule or nesting limit.");
    visited.add(rules);
    remaining -= rules.length;
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSKeyframesRule) names.add(rule.name);
      else if (rule instanceof CSSGroupingRule) collect(rule.cssRules, depth + 1);
      else if (rule instanceof CSSImportRule && rule.styleSheet) collect(rule.styleSheet.cssRules, depth + 1);
    }
  }
  for (const sheet of Array.from(document.styleSheets)) collect(sheet.cssRules);
  let i = 0;
  for (; i < Math.min(nodes.length, 2000) && findings.length < 100; i++) {
    const el = nodes[i]!;
    if (!(el instanceof HTMLElement) || el.matches("style,link,meta,template,br")) continue;
    if (el.closest("[data-kavio-block-window][hidden]")) continue;
    const target = el.id ? "#" + CSS.escape(el.id).slice(0,120) : el.localName + " (element " + (i+1) + ")";
    const warn = (code: HtmlFinding["code"], hint: string) => findings.push({frame,target,code,hint});
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    const text = Array.from(el.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim());
    if (style.animationName.split(", ").some(name => name !== "none" && !names.has(name))) {
      warn("MISSING_KEYFRAMES","Check the animation name and include its @keyframes rule.");
    }
    if (!text && el.tagName !== "IMG" && el.children.length) continue;
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) {
      warn("INVISIBLE","Check visibility and opacity at this frame.");
      continue;
    }
    if (rect.left < -0.5 || rect.top < -0.5 || rect.right > innerWidth+0.5 || rect.bottom > innerHeight+0.5)
      warn("OFF_CANVAS","Check position, dimensions and transform against the export canvas.");
    if (!text) continue;
    if ((style.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1) ||
        (style.overflowY !== "visible" && el.scrollHeight > el.clientHeight + 1))
      warn("CLIPPED_TEXT","Increase the text box or reduce type size or spacing.");
    const fg = luminance(style.color);
    let bg;
    // Transparent, image and gradient backgrounds need pixel-based inspection.
    for (let parent: Element | null = el; parent; parent = parent.parentElement) {
      const s = getComputedStyle(parent);
      if (s.backgroundImage !== "none" || Number(s.opacity) !== 1) break;
      if (s.backgroundColor === "rgba(0, 0, 0, 0)") continue;
      bg = luminance(s.backgroundColor);
      break;
    }
    if (fg !== undefined && bg !== undefined) {
      const ratio = (Math.max(fg,bg)+0.05)/(Math.min(fg,bg)+0.05);
      const size = parseFloat(style.fontSize);
      const threshold = size >= 24 || (size >= 18.67 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
      if (ratio < threshold) warn("LOW_CONTRAST", `Estimated contrast ${ratio.toFixed(2)}:1. Aim for ${threshold}:1 or higher.`);
    }
  }
  if (i < nodes.length || findings.length > 100) {
    findings.length = Math.min(findings.length, 99);
    findings.push({frame,target:"body",code:"SAMPLE_LIMIT",hint:"Inspection stopped at the per-frame element or finding limit."});
  }
  return findings;
}

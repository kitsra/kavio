import type { EasingValue } from "@kitsra/kavio-core";

/** Number of samples immediately before the next key needed by a linear
 * crop backend. The two endpoints are already in the plan. A hold needs
 * only the last picture before the cut, regardless of the interval length. */
export function cropInteriorSamples(key: {frame:number; easing?:EasingValue}, next: {frame:number}) {
  if (!key.easing || key.easing === "linear") return 0;
  const count = Math.max(0, next.frame - key.frame - 1);
  return key.easing === "hold" ? Math.min(1, count) : count;
}

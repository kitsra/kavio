import { validateComposition, type KavioDocument, type KavioEffect } from "@kitsra/kavio-schema";

/** Declarative plugins compile to built-in effects before render or caching. */
export interface EffectPlugin {
  apiVersion: 1;
  id: string;
  revision: number;
  effects: readonly KavioEffect[];
}
export interface EffectRequest {
  id: string;
  revision: number;
  layerId: string;
  amount: number;
}

function check(ok: unknown, detail: string): asserts ok {
  if (!ok) throw new TypeError("Invalid effect plugin: " + detail);
}
function exact(value: unknown, fields: string[]) {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field)),
    "expected fields " + fields.join(", "));
}
function scaled(effect: KavioEffect, amount: number): KavioEffect {
  check(effect && typeof effect === "object", "expected an effect");
  if (effect.type === "blur") {
    exact(effect, ["type","radius"]);
    check(Number.isFinite(effect.radius) && effect.radius >= 0 && effect.radius <= 64, "radius outside 0–64");
    return { type:"blur", radius:effect.radius * amount };
  }
  if (effect.type === "tint") {
    exact(effect, ["type","color"]);
    check(typeof effect.color === "string" && /^#[0-9a-f]{6}$/i.test(effect.color), "expected #RRGGBB");
    check(amount === 1, "tint requires full strength");
    return {type:"tint", color:effect.color};
  }
  exact(effect, ["type","value"]);
  check(["brightness","contrast","saturate"].includes(effect.type), "unsupported effect");
  check(Number.isFinite(effect.value) && effect.value >= 0 && effect.value <= 4, "value outside 0–4");
  return {type:effect.type, value:1 + (effect.value - 1) * amount};
}

export function applyEffectPlugin(document: KavioDocument, plugin: EffectPlugin, request: EffectRequest): KavioDocument {
  exact(plugin, ["apiVersion","id","revision","effects"]);
  exact(request, ["id","revision","layerId","amount"]);
  check(plugin.apiVersion === 1, "unsupported API version");
  check(typeof plugin.id === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(plugin.id) &&
    Number.isSafeInteger(plugin.revision) && plugin.revision > 0, "invalid identity");
  check(request.id === plugin.id && request.revision === plugin.revision, "identity mismatch");
  check(Number.isFinite(request.amount) && request.amount >= 0 && request.amount <= 1, "amount outside 0–1");
  check(Array.isArray(plugin.effects) && plugin.effects.length > 0 && plugin.effects.length <= 5, "expected 1–5 effects");
  const effects = Array.from(plugin.effects, effect => scaled(effect, request.amount));
  const copy = structuredClone(document);
  const target = copy.layers.find(layer => layer.id === request.layerId);
  check(target, "unknown layer");
  const combined = [...(target.effects ?? []), ...effects];
  check(new Set(combined.map(effect => effect.type)).size === combined.length, "duplicate effect on layer");
  target.effects = combined;
  const validation = validateComposition(copy);
  check(validation.ok, validation.errors[0]?.message ?? "invalid composition");
  return copy;
}

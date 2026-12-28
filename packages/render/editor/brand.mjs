const colors = ["captionColor", "highlightColor", "lowerColor", "lowerBackground"];
const fields = [...colors, "fontFamily", "captionScale"];

export function validateBrand(brand) {
  if (!brand || typeof brand !== "object" || Object.keys(brand).some(key => !fields.includes(key)) ||
      colors.some(key => typeof brand[key] !== "string" || !/^#[0-9a-f]{6}$/i.test(brand[key])) ||
      typeof brand.fontFamily !== "string" || !/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,79}$/u.test(brand.fontFamily) ||
      !Number.isFinite(brand.captionScale) || brand.captionScale < 0.75 || brand.captionScale > 2)
    throw new Error("Provide a local font family, four six-digit hex colors and caption scale from 0.75 to 2.");
}

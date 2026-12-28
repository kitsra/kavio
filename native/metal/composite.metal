#include <metal_stdlib>
using namespace metal;

#define KAVIO_METAL_SHADER_PROTOCOL 13

// Scalar fields share a 128-byte stride with the host record.
struct Layer {
    uint w, h, offset, solid;
    float a, b, tx, c, d, ty, opacity;
    uint maskMode;
    float maskOpacity;
    float grayscale, brightness, contrast, saturate;
    float tintR, tintG, tintB, tintA;
    float washR, washG, washB, washA, washOpacity;
    uint blend;
    uint revealMode;
    float revealA, revealB, revealC, revealD;
};
static_assert(sizeof(Layer) == 128, "Metal layer layout");

float maskCoverage(Layer l, float2 uv, device const uchar *mattes,
                   constant uint *matteOffsets, uint layerIndex) {
    uint mode = l.maskMode & 7u;
    if (mode == 0) return 1.0f;
    if (any(uv < 0.0f) || any(uv >= float2(l.w, l.h))) return 0.0f;
    float2 centered = uv / float2(l.w, l.h) - 0.5f;
    float coverage = 0.0f;
    if (mode == 1) coverage = 1.0f;
    else if (mode == 2) {
        float distance = length(centered * float2(l.w, l.h));
        float diagonal = length(float2(l.w, l.h));
        coverage = clamp((diagonal * 0.2525f - distance) / (diagonal * 0.0025f), 0.0f, 1.0f);
    } else if (mode == 3) {
        coverage = ((centered.x >= 0.0f && centered.y >= 0.0f) ||
                    (centered.x < 0.0f && centered.y < 0.0f)) ? 1.0f : 0.0f;
    } else if (mode == 4) {
        uint direction = (l.maskMode >> 9u) & 3u;
        float position = direction == 0u ? 1.0f - uv.y / float(l.h) :
                         direction == 1u ? uv.y / float(l.h) :
                         direction == 2u ? 1.0f - uv.x / float(l.w) : uv.x / float(l.w);
        float edge = float((l.maskMode >> 3u) & 63u) / 100.0f;
        coverage = edge == 0.0f ? (position >= 0.5f ? 1.0f : 0.0f) :
            clamp((position - (0.5f - edge)) / (2.0f * edge), 0.0f, 1.0f);
    } else if (mode == 5) {
        float distance = length(centered * float2(l.w, l.h));
        float position = distance / (length(float2(l.w, l.h)) * 0.5f);
        float edge = float((l.maskMode >> 3u) & 63u) / 100.0f;
        coverage = edge == 0.0f ? (position <= 0.5f ? 1.0f : 0.0f) :
            1.0f - clamp((position - (0.5f - edge)) / (2.0f * edge), 0.0f, 1.0f);
    } else if (mode == 6) {
        uint period = ((l.maskMode >> 11u) & 255u) + 1u;
        uint offset = (l.maskMode >> 19u) & 255u;
        float y = clamp(uv.y - 0.5f, 0.0f, float(l.h - 1));
        uint sourceY = (uint(floor(y)) + l.h - offset % l.h) % l.h;
        float top = sourceY % period < period / 2u ? 1.0f : 0.0f;
        float bottom = ((sourceY + 1u) % l.h) % period < period / 2u ? 1.0f : 0.0f;
        coverage = mix(top, bottom, fract(y));
    } else if (mode == 7) {
        // Retained coverage has exactly the layer's dimensions.  Use the
        // CPU sampler's half-pixel convention so transformed and device-video
        // layers see the same local-coordinate bilinear result.
        float2 q = clamp(uv - 0.5f, float2(0), float2(l.w - 1, l.h - 1));
        uint2 lo = uint2(q), hi = min(lo + 1, uint2(l.w - 1, l.h - 1));
        float2 fraction = fract(q);
        uint base = matteOffsets[layerIndex];
        float top = mix(float(mattes[base + lo.y * l.w + lo.x]),
                        float(mattes[base + lo.y * l.w + hi.x]), fraction.x);
        float bottom = mix(float(mattes[base + hi.y * l.w + lo.x]),
                           float(mattes[base + hi.y * l.w + hi.x]), fraction.x);
        coverage = mix(top, bottom, fraction.y) / 255.0f;
    }
    if ((l.maskMode & 0x80000000u) != 0) coverage = 1.0f - coverage;
    return coverage * l.maskOpacity;
}

float revealCoverage(Layer l, float2 uv) {
    if (l.revealMode == 0) return 1.0f;
    if (l.revealMode == 1) {
        return uv.x >= float(l.w) * l.revealD / 100.0f
            && uv.x < float(l.w) * (1.0f - l.revealB / 100.0f)
            && uv.y >= float(l.h) * l.revealA / 100.0f
            && uv.y < float(l.h) * (1.0f - l.revealC / 100.0f);
    }
    float2 centered = uv - float2(l.w, l.h) * 0.5f;
    if (l.revealMode == 2) {
        return dot(centered, centered) <= pow(l.revealA * 0.75f, 2.0f)
            * (float(l.w) * float(l.w) + float(l.h) * float(l.h)) / 2.0f;
    }
    if (l.revealMode == 3) {
        return abs(centered.x) / float(l.w) + abs(centered.y) / float(l.h) <= l.revealA;
    }
    if (l.revealMode == 4) {
        float2 point = uv / float2(l.w, l.h);
        if (l.revealB == 1.0f || l.revealB == 3.0f) point.x = 1.0f - point.x;
        if (l.revealB == 2.0f || l.revealB == 3.0f) point.y = 1.0f - point.y;
        return point.x + point.y <= l.revealA * 2.0f;
    }
    if (l.revealA <= 0.0f) return 0.0f;
    if (l.revealA >= 1.0f) return 1.0f;
    float2 point = uv / float2(l.w, l.h);
    if (l.revealMode == 5) {
        uint steps = max(2u, uint(ceil(l.revealA * 24.0f)));
        float sign = (l.revealB == 0.0f || l.revealB == 1.0f) ? -1.0f : 1.0f;
        float2 previous(0.0f);
        bool inside = false;
        for (uint i = 0; i <= steps + 1; ++i) {
            float2 next;
            if (i > steps) next = float2(0.0f);
            else {
                float angle = (-90.0f + sign * l.revealA * 360.0f * float(i) / float(steps)) * 0.017453292519943295f;
                float s = sin(angle), c = cos(angle);
                float scale = 0.5f / max(abs(c), abs(s));
                next = float2(c * scale, s * scale);
            }
            float py = point.y - 0.5f;
            float px = point.x - 0.5f;
            if ((previous.y > py) != (next.y > py)
                && px < (next.x - previous.x) * (py - previous.y) / (next.y - previous.y) + previous.x) inside = !inside;
            previous = next;
        }
        return inside;
    }
    if (l.revealMode >= 6 && l.revealMode <= 8) {
        uint rows = uint(l.revealC), columns = uint(l.revealD);
        float x = point.x * float(columns), y = point.y * float(rows);
        uint column = uint(floor(x)), row = uint(floor(y));
        uint total = rows * columns;
        uint order;
        if (l.revealMode == 8) {
            float cy = float(rows - 1) * 0.5f, cx = float(columns - 1) * 0.5f;
            float d = max(length(float2(cy, cx)), 1.0f);
            order = uint(round(length(float2(float(row) - cy, float(column) - cx)) / d * float(total - 1)));
        } else if (l.revealB == 0.0f) order = row * columns + columns - 1 - column;
        else if (l.revealB == 1.0f) order = column * rows + rows - 1 - row;
        else if (l.revealB == 2.0f) order = column * rows + row;
        else order = row * columns + column;
        float delay = (total <= 1 || l.revealMode == 6) ? 0.0f
            : float(order) / float(total - 1) * (l.revealMode == 8 ? 0.55f : 0.75f);
        float progress = clamp((l.revealA - delay) / (1.0f - delay), 0.0f, 1.0f);
        x = fract(x); y = fract(y);
        if (l.revealMode == 8) return abs(x - 0.5f) <= progress * 0.5f && abs(y - 0.5f) <= progress * 0.5f;
        if (l.revealB == 0.0f) return x >= 1.0f - progress;
        if (l.revealB == 1.0f) return y >= 1.0f - progress;
        if (l.revealB == 2.0f) return y < progress;
        return x < progress;
    }
    return 0.0f;
}

float3 colorEffects(Layer l, float3 rgb) {
    if (l.grayscale > 0.0f) {
        float luma = dot(rgb, float3(0.2126f, 0.7152f, 0.0722f));
        rgb = mix(rgb, float3(luma), l.grayscale);
    }
    rgb *= l.brightness;
    rgb = (rgb - 127.5f) * l.contrast + 127.5f;
    float luma = dot(rgb, float3(0.2126f, 0.7152f, 0.0722f));
    rgb = float3(luma) + (rgb - float3(luma)) * l.saturate;
    float amount = l.tintA / 255.0f;
    return rgb * (1.0f - amount + amount * float3(l.tintR, l.tintG, l.tintB) / 255.0f);
}

// CPU wash is source-over into a straight-alpha sample before grayscale and
// general color controls. Keep the same order and arithmetic on the GPU.
float4 applyWash(Layer l, float4 p) {
    float washAlpha = l.washOpacity * l.washA / 255.0f;
    float baseAlpha = p.a / 255.0f * (1.0f - washAlpha);
    float alpha = washAlpha + baseAlpha;
    if (alpha > 0.0f) {
        p.rgb = (float3(l.washR, l.washG, l.washB) * washAlpha + p.rgb * baseAlpha) / alpha;
    }
    p.a = alpha * 255.0f;
    return p;
}

float4 premult(uchar4 p) {
    return float4(float3(p.rgb) * (float(p.a) / 255.0f), float(p.a));
}

float3 blendColor(uint mode, float3 back, float3 src) {
    switch (mode) {
        case 1: return back * src / 255.0f;
        case 2: return back + src - back * src / 255.0f;
        case 3:
        case 8: {
            float3 pivot = mode == 3 ? back : src;
            return select(255.0f - 2.0f * (255.0f - back) * (255.0f - src) / 255.0f,
                          2.0f * back * src / 255.0f, pivot <= 127.5f);
        }
        case 4: return min(back, src);
        case 5: return max(back, src);
        case 6: return abs(back - src);
        case 7: return back + src - 2.0f * back * src / 255.0f;
        default: return src;
    }
}

// Local pixel centers map into the selected source rectangle. Clamp before
// mapping so a rotated or enlarged layer never samples outside its crop.
inline float4 videoSample(texture2d<float> image, float2 uv, Layer layer, float4 crop, uint turns) {
    constexpr sampler linearPixels(coord::pixel, address::clamp_to_edge, filter::linear);
    float2 coded = float2(image.get_width(),image.get_height());
    if (crop.z != 0.0f) {
        uv = crop.xy + clamp(uv,float2(0.5f),float2(layer.w,layer.h)-0.5f) * crop.zw;
        // Transparent contain and natural-size margins expose underlying layers.
        if (any(uv < 0.0f) || any(uv >= ((turns & 1u) ? coded.yx : coded)))
            return float4(0.0f);
    }
    // Display-space pixel centers map back to the original IOSurface.
    if (turns == 1) uv = float2(uv.y, coded.y-uv.x);
    else if (turns == 2) uv = coded-uv;
    else if (turns == 3) uv = float2(coded.x-uv.y,uv.x);
    return image.sample(linearPixels,uv) * 255.0f;
}

kernel void composite(texture2d<float, access::write> dst [[texture(0)]],
                      array<texture2d<float>, 8> video [[texture(1)]],
                      array<texture2d<float, access::read>, 8> blurred [[texture(9)]],
                      constant Layer *layers [[buffer(0)]],
                      device const uchar4 *pixels [[buffer(1)]],
                      constant uint &count [[buffer(2)]],
                      constant uchar4 &background [[buffer(3)]],
                      constant uint2 *blur [[buffer(4)]],
                      device const uchar *mattes [[buffer(5)]],
                      constant uint *matteOffsets [[buffer(6)]],
                      constant float4 *crops [[buffer(7)]],
                      constant uint *turns [[buffer(8)]],
                      uint2 xy [[thread_position_in_grid]]) {
    float2 pos = float2(xy) + 0.5f;
    float3 rgb = float3(background.rgb);
    for (uint i = 0; i < count; ++i) {
        Layer l = layers[i];
        if (l.opacity <= 0) continue;
        float2 uv(l.a * pos.x + l.b * pos.y + l.tx, l.c * pos.x + l.d * pos.y + l.ty);
        float padding = float(blur[i].y);
        if (any(uv < -padding) || any(uv >= float2(l.w, l.h) + padding)) continue;
        float4 p;
        uint blurSlot = blur[i].x;
        if (blurSlot != 0) {
            uint pad = blur[i].y;
            texture2d<float, access::read> source = blurred[blurSlot - 1];
            float2 q = clamp(uv + float(pad) - 0.5f, float2(0), float2(source.get_width()-1, source.get_height()-1));
            uint2 lo = uint2(q), hi = min(lo+1, uint2(source.get_width()-1, source.get_height()-1));
            float2 f = fract(q);
            p = mix(mix(source.read(lo), source.read(uint2(hi.x,lo.y)), f.x), mix(source.read(uint2(lo.x,hi.y)), source.read(hi), f.x), f.y);
            if (p.a > 0) p.rgb *= 255.0f / p.a;
        } else if (l.solid == 2) {
            p = videoSample(video[l.offset],uv,l,crops[i],turns[i]);
        } else if (l.solid) {
            p = float4(pixels[l.offset]);
        } else {
            float2 q = clamp(uv - 0.5f, float2(0), float2(l.w-1, l.h-1));
            uint2 lo = uint2(q), hi = min(lo+1, uint2(l.w-1, l.h-1));
            float2 f = fract(q);
            device const uchar4 *top = pixels + l.offset + lo.y*l.w;
            device const uchar4 *bottom = pixels + l.offset + hi.y*l.w;
            p = mix(mix(premult(top[lo.x]), premult(top[hi.x]), f.x),
                    mix(premult(bottom[lo.x]), premult(bottom[hi.x]), f.x), f.y);
            if (p.a > 0) p.rgb *= 255.0f / p.a;
        }
        if (!blurSlot) p = applyWash(l, p);
        float alpha = p.a / 255.0f * l.opacity
            * maskCoverage(l, uv, mattes, matteOffsets, i) * revealCoverage(l, uv);
        rgb = floor(blendColor(l.blend, rgb, colorEffects(l, p.rgb)) * alpha + rgb * (1.0f - alpha) + 0.5f);
    }
    dst.write(float4(rgb / 255.0f, 1.0f), xy);
}

// CPU blur begins with transparent padding and premultiplied straight RGBA.
// Keep the same representation through all six box passes.
kernel void blur_seed(texture2d<float, access::sample> video [[texture(1)]],
                      texture2d<float, access::write> out [[texture(0)]],
                      constant Layer &layer [[buffer(0)]],
                      device const uchar4 *pixels [[buffer(1)]],
                      constant uint &pad [[buffer(2)]],
                      constant float4 &crop [[buffer(3)]],
                      constant uint &turns [[buffer(4)]],
                      uint2 xy [[thread_position_in_grid]]) {
    if (xy.x >= out.get_width() || xy.y >= out.get_height()) return;
    if (xy.x < pad || xy.y < pad || xy.x >= layer.w + pad || xy.y >= layer.h + pad) {
        out.write(float4(0), xy); return;
    }
    uint2 source = xy - uint2(pad);
    float4 p;
    if (layer.solid == 2) {
        p = videoSample(video,float2(source)+0.5f,layer,crop,turns);
    } else if (layer.solid) p = float4(pixels[layer.offset]);
    else p = float4(pixels[layer.offset + source.y * layer.w + source.x]);
    p = applyWash(layer, p);
    float alpha = p.a / 255.0f;
    out.write(float4(p.rgb * alpha, p.a), xy);
}

kernel void blur_horizontal(texture2d<float, access::read> src [[texture(0)]],
                            texture2d<float, access::write> dst [[texture(1)]],
                            constant uint &radius [[buffer(0)]],
                            uint2 xy [[thread_position_in_grid]]) {
    if (xy.x >= dst.get_width() || xy.y >= dst.get_height()) return;
    float4 sum(0); uint width = src.get_width();
    for (int dx = -int(radius); dx <= int(radius); ++dx) {
        int x = int(xy.x) + dx;
        if (x >= 0 && x < int(width)) sum += src.read(uint2(x, xy.y));
    }
    dst.write(sum / float(radius * 2 + 1), xy);
}

kernel void blur_vertical(texture2d<float, access::read> src [[texture(0)]],
                          texture2d<float, access::write> dst [[texture(1)]],
                          constant uint &radius [[buffer(0)]],
                          uint2 xy [[thread_position_in_grid]]) {
    if (xy.x >= dst.get_width() || xy.y >= dst.get_height()) return;
    float4 sum(0); uint height = src.get_height();
    for (int dy = -int(radius); dy <= int(radius); ++dy) {
        int y = int(xy.y) + dy;
        if (y >= 0 && y < int(height)) sum += src.read(uint2(xy.x, y));
    }
    dst.write(sum / float(radius * 2 + 1), xy);
}

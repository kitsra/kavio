// Strict preferredTransform handling shared by VideoToolbox helpers. The
// transform must be an unmirrored quarter-turn that maps the coded rectangle
// exactly onto its upright display rectangle.
#import <CoreGraphics/CoreGraphics.h>
#include <math.h>

static inline BOOL KavioTransformNear(CGFloat value, CGFloat expected) {
  return fabs(value - expected) <= 0.00001;
}

static inline BOOL KavioDisplayTranslation(CGFloat tx, CGFloat ty,
                                           CGFloat expectedX, CGFloat expectedY) {
  return (KavioTransformNear(tx, expectedX) && KavioTransformNear(ty, expectedY)) ||
      (KavioTransformNear(tx, 0) && KavioTransformNear(ty, 0));
}

// Returns clockwise 0/90/180/270-degree turns as 0..3, or -1 for any scale,
// mirror, shear, fractional rotation, or translation not required by the
// coded display rectangle.
static inline NSInteger KavioQuarterTurns(CGAffineTransform transform,
                                          size_t codedWidth,
                                          size_t codedHeight) {
  if (!codedWidth || !codedHeight) return -1;
  const CGFloat width = (CGFloat)codedWidth;
  const CGFloat height = (CGFloat)codedHeight;
  if (KavioTransformNear(transform.a, 1) && KavioTransformNear(transform.b, 0) &&
      KavioTransformNear(transform.c, 0) && KavioTransformNear(transform.d, 1) &&
      KavioTransformNear(transform.tx, 0) && KavioTransformNear(transform.ty, 0))
    return 0;
  if (KavioTransformNear(transform.a, 0) && KavioTransformNear(transform.b, 1) &&
      KavioTransformNear(transform.c, -1) && KavioTransformNear(transform.d, 0) &&
      KavioDisplayTranslation(transform.tx, transform.ty, height, 0))
    return 1;
  if (KavioTransformNear(transform.a, -1) && KavioTransformNear(transform.b, 0) &&
      KavioTransformNear(transform.c, 0) && KavioTransformNear(transform.d, -1) &&
      KavioDisplayTranslation(transform.tx, transform.ty, width, height))
    return 2;
  if (KavioTransformNear(transform.a, 0) && KavioTransformNear(transform.b, -1) &&
      KavioTransformNear(transform.c, 1) && KavioTransformNear(transform.d, 0) &&
      KavioDisplayTranslation(transform.tx, transform.ty, 0, width))
    return 3;
  return -1;
}

#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <VideoToolbox/VideoToolbox.h>
#import "kavio-vt-format.h"
#import "kavio-vt-orientation.h"
#import "kavio-vt-presentation.h"
#if defined(__ARM_NEON)
#include <arm_neon.h>
#endif

typedef struct {
  CVPixelBufferRef pixel;
  OSStatus status;
  CMTime presentation;
} Slot;
static void fail(NSString *m) {
  fprintf(stderr, "KAVIO_VT_ERROR: %s\n", m.UTF8String);
  exit(2);
}
static void output(void *unused, void *sourceFrame, OSStatus status,
                   VTDecodeInfoFlags flags, CVImageBufferRef image, CMTime pts,
                   CMTime duration) {
  (void)unused;
  (void)flags;
  (void)duration;
  Slot *slot = sourceFrame;
  if (status != noErr) {
    slot->status = status;
    return;
  }
  if (!image || slot->pixel) {
    slot->status = kVTInvalidSessionErr;
    return;
  }
  slot->pixel = CVPixelBufferRetain(image);
  slot->presentation = pts;
}
static void writeRGBA(CVPixelBufferRef p, size_t codedWidth, size_t codedHeight,
                      NSInteger turns) {
  if (CVPixelBufferGetPixelFormatType(p) != kCVPixelFormatType_32BGRA ||
      CVPixelBufferGetWidth(p) != codedWidth ||
      CVPixelBufferGetHeight(p) != codedHeight)
    fail(@"unexpected decoded pixel buffer");
  if (CVPixelBufferLockBaseAddress(p, kCVPixelBufferLock_ReadOnly) !=
      kCVReturnSuccess)
    fail(@"cannot lock pixel buffer");
  size_t displayWidth = (turns & 1) ? codedHeight : codedWidth;
  size_t displayHeight = (turns & 1) ? codedWidth : codedHeight;
  // Group scanlines so the pipe does not need one write per row. Keep
  // scratch bounded even for a portrait 4K source.
  const size_t batch = MIN(displayHeight, 16u);
  uint8_t *rows = malloc(displayWidth * 4 * batch);
  if (!rows)
    fail(@"cannot allocate RGBA scanlines");
  const uint8_t *base = CVPixelBufferGetBaseAddress(p);
  size_t stride = CVPixelBufferGetBytesPerRow(p);
  for (size_t y = 0; y < displayHeight; y++) {
    uint8_t *row = rows + (y % batch) * displayWidth * 4;
    size_t x = 0;
#if defined(__ARM_NEON)
    if (turns == 0) {
      const uint8_t *src = base + y * stride;
      for (; x + 16 <= displayWidth; x += 16) {
        uint8x16x4_t pixel = vld4q_u8(src + x * 4);
        uint8x16_t blue = pixel.val[0];
        pixel.val[0] = pixel.val[2];
        pixel.val[2] = blue;
        vst4q_u8(row + x * 4, pixel);
      }
    }
#endif
    for (; x < displayWidth; x++) {
      size_t sourceX = x, sourceY = y;
      switch (turns) {
        case 1: sourceX = y; sourceY = codedHeight - 1 - x; break;
        case 2: sourceX = codedWidth - 1 - x; sourceY = codedHeight - 1 - y; break;
        case 3: sourceX = codedWidth - 1 - y; sourceY = x; break;
      }
      const uint8_t *bgra = base + sourceY * stride + sourceX * 4;
      row[4 * x] = bgra[2];
      row[4 * x + 1] = bgra[1];
      row[4 * x + 2] = bgra[0];
      row[4 * x + 3] = bgra[3];
    }
    size_t count = y % batch + 1;
    if (count == batch || y + 1 == displayHeight) {
      size_t pixels = count * displayWidth;
      if (fwrite(rows, 4, pixels, stdout) != pixels) fail(@"stdout closed");
    }
  }
  free(rows);
  CVPixelBufferUnlockBaseAddress(p, kCVPixelBufferLock_ReadOnly);
}

// A sample remains active over [presentation, cutoff). Grid times are CMTime
// rationals, so VFR boundaries and 23.976/29.97 output clocks never depend on
// a binary floating-point comparison.
static void emitHeld(Slot *held, CMTime first, CMTime cutoff,
                     KavioFrameRate rate,
                     NSUInteger *outputFrames, size_t codedWidth,
                     size_t codedHeight, NSInteger turns) {
  if (!held->pixel || !CMTIME_IS_NUMERIC(held->presentation) ||
      !CMTIME_IS_NUMERIC(cutoff) ||
      CMTimeCompare(cutoff, held->presentation) <= 0)
    fail(@"invalid active VideoToolbox picture interval");
  while (true) {
    CMTime grid = KavioGridTime(*outputFrames, rate);
    if (!CMTIME_IS_NUMERIC(grid)) fail(@"output frame clock overflow");
    if (CMTimeCompare(grid, CMTimeSubtract(cutoff,first)) >= 0) break;
    if (CMTimeCompare(grid, CMTimeSubtract(held->presentation,first)) < 0)
      fail(@"output frame clock preceded active picture");
    writeRGBA(held->pixel, codedWidth, codedHeight, turns);
    if (*outputFrames == NSUIntegerMax)
      fail(@"output frame count overflow");
    (*outputFrames)++;
  }
}

static void releaseSlot(Slot *slot) {
  if (slot->pixel) CFRelease(slot->pixel);
  slot->pixel = NULL;
  slot->status = noErr;
  slot->presentation = kCMTimeInvalid;
}
static Slot *freeSlot(Slot *slots, NSUInteger limit) {
  for (NSUInteger index = 0; index < limit; index++)
    if (!slots[index].pixel && !CMTIME_IS_NUMERIC(slots[index].presentation)) return &slots[index];
  return NULL;
}
static Slot *slotAtPresentation(Slot *slots, NSUInteger limit, CMTime presentation) {
  for (NSUInteger index = 0; index < limit; index++)
    if (slots[index].pixel && CMTimeCompare(slots[index].presentation, presentation) == 0) return &slots[index];
  return NULL;
}
static BOOL hasDuplicatePresentation(Slot *slots, NSUInteger limit,
                                     Slot *candidate) {
  for (NSUInteger index = 0; index < limit; index++)
    if (&slots[index] != candidate && slots[index].pixel &&
        CMTimeCompare(slots[index].presentation, candidate->presentation) == 0)
      return YES;
  return NO;
}
static void drainPresentation(Slot *slots, NSUInteger limit, NSUInteger *count,
                              KavioPresentation *clock, KavioFrameRate rate,
                              NSUInteger *outputFrames, size_t codedWidth,
                              size_t codedHeight, NSInteger turns) {
  while (!clock.finished) {
    CMTime expected = clock.next;
    if (!CMTIME_IS_NUMERIC(expected)) fail(@"invalid expected presentation timestamp");
    Slot *slot = slotAtPresentation(slots, limit, expected);
    if (!slot) return;
    CMTime cutoff = [clock advance];
    emitHeld(slot, clock.first, cutoff, rate, outputFrames, codedWidth, codedHeight, turns);
    releaseSlot(slot);
    if (!*count) fail(@"VideoToolbox pending picture underflow");
    (*count)--;
  }
}
int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSUInteger firstFrame;
    BOOL header;
    if (!KavioFirstFrame(&argc, argv, &firstFrame, &header)) fail(@"invalid --first-frame");
    if (argc != 9 || strcmp(argv[1], "--input") || strcmp(argv[3], "--width") ||
        strcmp(argv[5], "--height") || strcmp(argv[7], "--fps"))
      fail(@"usage: --input <absolute-file> --width <pixels> --height <pixels> "
           @"--fps <fps> [[--window-header] --first-frame N]");
    NSString *path = [NSString stringWithUTF8String:argv[2]];
    long w = strtol(argv[4], NULL, 10), h = strtol(argv[6], NULL, 10);
    KavioFrameRate outputRate;
    if (![path isAbsolutePath] ||
        ![[NSFileManager defaultManager] isReadableFileAtPath:path] || w < 1 ||
        h < 1 || !KavioParseFrameRate(argv[8], &outputRate))
      fail(@"invalid local input or dimensions");
    NSDictionary *assetOptions = @{
      AVURLAssetReferenceRestrictionsKey :
          @(AVAssetReferenceRestrictionForbidAll)
    };
    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:path]
                                            options:assetOptions];
    NSArray *tracks = [asset tracksWithMediaType:AVMediaTypeVideo];
    if (tracks.count != 1)
      fail(@"exactly one video track required");
    AVAssetTrack *track = tracks.firstObject;
    CMVideoFormatDescriptionRef format =
        (__bridge CMVideoFormatDescriptionRef)
            track.formatDescriptions.firstObject;
    if (track.formatDescriptions.count != 1) fail(@"expected a single stable compressed format");
    NSString *formatError = KavioStandaloneCompressedFormatError(format);
    if (formatError)
      fail(formatError);
    CMVideoDimensions coded = CMVideoFormatDescriptionGetDimensions(format);
    if (coded.width <= 0 || coded.height <= 0)
      fail(@"invalid coded video dimensions");
    NSInteger turns = KavioQuarterTurns(track.preferredTransform,
                                        coded.width, coded.height);
    if (turns < 0) fail(@"preferredTransform must be an unmirrored quarter-turn");
    size_t displayWidth = (turns & 1) ? coded.height : coded.width;
    size_t displayHeight = (turns & 1) ? coded.width : coded.height;
    if (!coded.width || !coded.height || (size_t)w != displayWidth ||
        (size_t)h != displayHeight)
      fail(@"display dimensions must match layer");
    NSError *err = nil;
    AVAssetReader *reader = [[AVAssetReader alloc] initWithAsset:asset
                                                           error:&err];
    if (!reader)
      fail([NSString stringWithFormat:@"asset reader: %@", err]);
    AVAssetReaderTrackOutput *out =
        [[AVAssetReaderTrackOutput alloc] initWithTrack:track
                                         outputSettings:nil];
    out.alwaysCopiesSampleData = NO;
    if (![reader canAddOutput:out])
      fail(@"cannot read compressed samples");
    [reader addOutput:out];
    if (![reader startReading])
      fail([NSString stringWithFormat:@"reader: %@", reader.error]);
    KavioPresentation *clock = [[KavioPresentation alloc] initWithTrack:track];
    if (!clock || !CMTIME_IS_NUMERIC(clock.first) || clock.finished)
      fail(@"invalid presentation clock");
    const NSUInteger pendingLimit = KavioPendingLimit(coded.width, coded.height, 1);
    if (!pendingLimit) fail(@"invalid VideoToolbox pending picture limit");
    Slot *pending = calloc(pendingLimit, sizeof(*pending));
    if (!pending) fail(@"cannot allocate VideoToolbox pending pictures");
    for (NSUInteger index = 0; index < pendingLimit; index++)
      pending[index].presentation = kCMTimeInvalid;
    NSUInteger pendingCount = 0;
    VTDecompressionSessionRef session = NULL;
    NSUInteger sourceFrames = 0, outputFrames = firstFrame;
    CMSampleBufferRef sample = NULL;
    while ((sample = [out copyNextSampleBuffer]) &&
           CMSampleBufferGetNumSamples(sample) == 0) {
      CFRelease(sample);
    }
    while (sample) @autoreleasepool {
      if (!session) {
        NSDictionary *spec = @{
          (__bridge NSString *)
          kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder :
              @YES
        };
        NSDictionary *attrs = @{
          (__bridge NSString *)
          kCVPixelBufferPixelFormatTypeKey : @(kCVPixelFormatType_32BGRA),
          (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey : @{}
        };
        VTDecompressionOutputCallbackRecord cb = {output, NULL};
        OSStatus s = VTDecompressionSessionCreate(
            kCFAllocatorDefault, format, (__bridge CFDictionaryRef)spec,
            (__bridge CFDictionaryRef)attrs, &cb, &session);
        CFTypeRef hw = NULL;
        BOOL ok =
            s == noErr && session &&
            VTSessionCopyProperty(
                session,
                kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder,
                kCFAllocatorDefault, &hw) == noErr &&
            hw && CFGetTypeID(hw) == CFBooleanGetTypeID() &&
            CFBooleanGetValue(hw);
        if (hw)
          CFRelease(hw);
        if (!ok) {
          CFRelease(sample);
          fail(@"required hardware decoder unavailable");
        }
        if (header && !KavioWriteWindowHeader(firstFrame)) fail(@"window header write failed");
      }
      if (pendingCount >= pendingLimit) fail(@"VideoToolbox reorder window exceeds reserved surfaces");
      if (clock.finished)
        fail(@"extra VideoToolbox compressed sample");
      CMTime submitted = CMSampleBufferGetOutputPresentationTimeStamp(sample);
      if (!CMTIME_IS_NUMERIC(submitted)) fail(@"compressed sample has invalid output timestamp");
      Slot *decoded = freeSlot(pending, pendingLimit);
      if (!decoded) fail(@"VideoToolbox pending picture capacity exhausted");
      decoded->status = noErr;
      decoded->pixel = NULL;
      decoded->presentation = kCMTimeInvalid;
      // Preserve edit-list timing and sample attachments through the callback.
      OSStatus s = VTDecompressionSessionDecodeFrame(session, sample, 0, decoded, NULL);
      CFRelease(sample);
      if (s != noErr ||
          VTDecompressionSessionWaitForAsynchronousFrames(session) != noErr ||
          decoded->status != noErr || !decoded->pixel) {
        fprintf(stderr, "KAVIO_VT_DECODE_STATUS: submit=%d callback=%d\n",
                (int)s, (int)decoded->status);
        fail(@"VideoToolbox decode failed");
      }
      if (!CMTIME_IS_NUMERIC(decoded->presentation))
        fail(@"VideoToolbox returned an invalid picture timestamp");
      if (CMTimeCompare(decoded->presentation, submitted) != 0)
        fail(@"VideoToolbox returned a mismatched picture timestamp");
      if (clock.finished || CMTimeCompare(decoded->presentation, clock.next) < 0)
        fail(@"late VideoToolbox picture timestamp");
      if (hasDuplicatePresentation(pending, pendingLimit, decoded))
        fail(@"duplicate VideoToolbox picture timestamp");
      pendingCount++;
      drainPresentation(pending, pendingLimit, &pendingCount, clock, outputRate,
                        &outputFrames, coded.width, coded.height, turns);
      sourceFrames++;
      sample = [out copyNextSampleBuffer];
      while (sample && CMSampleBufferGetNumSamples(sample) == 0) {
        CFRelease(sample);
        sample = [out copyNextSampleBuffer];
      }
    }
    if (reader.status != AVAssetReaderStatusCompleted || !sourceFrames ||
        pendingCount || !clock.finished)
      fail([NSString
          stringWithFormat:@"reader did not complete: %@", reader.error]);
    VTDecompressionSessionInvalidate(session);
    CFRelease(session);
    free(pending);
    if (fflush(stdout))
      fail(@"stdout flush failed");
    fprintf(stderr,
            "{\"backend\":\"videotoolbox\",\"hardware\":true,\"frames\":%lu,\"sourceFrames\":%lu}\n",
            (unsigned long)(outputFrames - firstFrame), (unsigned long)sourceFrames);
    return 0;
  }
}

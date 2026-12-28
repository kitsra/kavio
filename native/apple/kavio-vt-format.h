// Private validation shared by the standalone RGBA VideoToolbox helpers.
// Device-video has a separate, explicitly broader contract for shared Metal
// surfaces; do not use this validator there without changing that contract.
#import <CoreMedia/CoreMedia.h>
#import <Foundation/Foundation.h>
#include <limits.h>
#include <stdint.h>
#include <string.h>
#include <stdio.h>

typedef struct {
  int32_t numerator;
  int32_t denominator;
} KavioFrameRate;

// Decode references from the source origin, but start the output clock at
// the first requested sample. Earlier pictures need no RGBA conversion.
static BOOL KavioFirstFrame(int *argc, const char *argv[], NSUInteger *first, BOOL *header) {
  *header = NO;
  *first = 0;
  if (*argc < 11 || strcmp(argv[*argc - 2], "--first-frame")) return YES;
  const char *p = argv[*argc - 1];
  if (!*p) return NO;
  while (*p) {
    if (*p < '0' || *p > '9') return NO;
    *first = *first * 10 + (NSUInteger)(*p++ - '0');
    if (*first > 216000) return NO;
  }
  *argc -= 2;
  if (*argc > 9 && !strcmp(argv[*argc - 1], "--window-header")) {
    *header = YES;
    (*argc)--;
  }
  return YES;
}

// A reverse reader can stop before EOF. Acknowledge the output clock after
// hardware session verification, before any pixels reach the parent.
static BOOL KavioWriteWindowHeader(NSUInteger first) {
  const uint8_t bytes[] = {'K','V','W','1', (uint8_t)(first >> 24),
    (uint8_t)(first >> 16), (uint8_t)(first >> 8), (uint8_t)first};
  return fwrite(bytes, 1, sizeof(bytes), stdout) == sizeof(bytes) && fflush(stdout) == 0;
}

static int64_t KavioGcd(int64_t left, int64_t right) {
  while (right) {
    int64_t remainder = left % right;
    left = right;
    right = remainder;
  }
  return left;
}

// Parse the CLI's decimal output rate without passing through binary floating
// point. Kavio's composition rate is bounded to 1..240 fps; six fractional
// digits keep the CMTime timescale small while retaining common 23.976/29.97
// rates exactly.
static BOOL KavioParseFrameRate(const char *text, KavioFrameRate *rate) {
  if (!text || !*text || !rate) return NO;
  int64_t whole = 0, fraction = 0, denominator = 1;
  const char *cursor = text;
  if (*cursor == '+') cursor++;
  if (*cursor < '0' || *cursor > '9') return NO;
  while (*cursor >= '0' && *cursor <= '9') {
    if (whole > (INT64_MAX - 9) / 10) return NO;
    whole = whole * 10 + (*cursor++ - '0');
  }
  if (*cursor == '.') {
    cursor++;
    unsigned digits = 0;
    while (*cursor >= '0' && *cursor <= '9') {
      if (digits++ >= 6 || fraction > (INT64_MAX - 9) / 10) return NO;
      fraction = fraction * 10 + (*cursor++ - '0');
      denominator *= 10;
    }
    if (!digits) return NO;
  }
  if (*cursor || denominator <= 0 || whole > 240) return NO;
  int64_t numerator = whole * denominator + fraction;
  if (numerator < denominator || numerator > 240 * denominator) return NO;
  int64_t divisor = KavioGcd(numerator, denominator);
  numerator /= divisor;
  denominator /= divisor;
  if (numerator > INT32_MAX || denominator > INT32_MAX) return NO;
  rate->numerator = (int32_t)numerator;
  rate->denominator = (int32_t)denominator;
  return YES;
}

static CMTime KavioGridTime(NSUInteger index, KavioFrameRate rate) {
  if (!rate.numerator || !rate.denominator ||
      index > (NSUInteger)(INT64_MAX / rate.denominator)) return kCMTimeInvalid;
  return CMTimeMake((int64_t)index * rate.denominator, rate.numerator);
}

// The standalone path writes 8-bit RGBA without color management. Accept only
// a fully described HEVC Main SDR bitstream; unknown descriptions, Main 10,
// HDR transfers, and broader profiles fail before a decoder is created.
static NSString *KavioStandaloneCompressedFormatError(CMVideoFormatDescriptionRef format) {
  if (!format) return @"missing compressed video format";
  FourCharCode codec = CMVideoFormatDescriptionGetCodecType(format);
  if (codec == kCMVideoCodecType_H264) return nil;
  if (codec != kCMVideoCodecType_HEVC) return @"video must contain H.264 or HEVC Main compressed samples";

  CFDictionaryRef atoms = CMFormatDescriptionGetExtension(
      format, kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms);
  if (!atoms || CFGetTypeID(atoms) != CFDictionaryGetTypeID())
    return @"HEVC requires an hvcC sample description";
  CFTypeRef atom = CFDictionaryGetValue(atoms, CFSTR("hvcC"));
  if (!atom || CFGetTypeID(atom) != CFDataGetTypeID() || CFDataGetLength((CFDataRef)atom) < 23)
    return @"HEVC requires a valid hvcC sample description";
  const UInt8 *bytes = CFDataGetBytePtr((CFDataRef)atom);
  // ISO/IEC 14496-15 HEVCDecoderConfigurationRecord: byte 1 is the general
  // profile IDC; bytes 17/18 carry luma/chroma bitDepthMinus8.
  if (bytes[0] != 1 || (bytes[1] & 0xdf) != 1 || (bytes[16] & 3) != 1)
    return @"HEVC must use the 8-bit Main profile";
  if ((bytes[17] & 0x07) != 0 || (bytes[18] & 0x07) != 0)
    return @"HEVC Main 10 and other high-bit-depth inputs are unsupported";

  CFTypeRef primaries = CMFormatDescriptionGetExtension(
      format, kCMFormatDescriptionExtension_ColorPrimaries);
  CFTypeRef transfer = CMFormatDescriptionGetExtension(
      format, kCMFormatDescriptionExtension_TransferFunction);
  CFTypeRef matrix = CMFormatDescriptionGetExtension(
      format, kCMFormatDescriptionExtension_YCbCrMatrix);
  if (!primaries || !matrix || !transfer ||
      !CFEqual(primaries, kCMFormatDescriptionColorPrimaries_ITU_R_709_2) ||
      !CFEqual(matrix, kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2) ||
      (!CFEqual(transfer, kCMFormatDescriptionTransferFunction_ITU_R_709_2) &&
       !CFEqual(transfer, kCMFormatDescriptionTransferFunction_sRGB)))
    return @"HEVC requires explicit BT.709 or sRGB SDR color metadata";
  return nil;
}

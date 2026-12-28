#import <AVFoundation/AVFoundation.h>

// Bound compressed-picture reordering independently from the Metal draw ring.
// Reserve at most three additional decoded surfaces beyond normal prefetch.
enum { KavioMaxPending = 7 };
static inline NSUInteger KavioPendingLimit(NSUInteger width, NSUInteger height, NSUInteger depth) {
  uint64_t allowance = 96ull * 1024 * 1024;
  const char *limit = getenv("KAVIO_VT_REORDER_BYTES");
  if (limit) {
    char *end = NULL;
    unsigned long long bytes = strtoull(limit,&end,10);
    if (!*limit || *end || bytes > allowance) return depth;
    allowance = bytes;
  }
  return MIN(KavioMaxPending, depth + MIN(3ull, allowance / (4ull * width * height)));
}

// Compressed samples arrive in decode order. A presentation-order cursor
// supplies the next exact timestamp without collecting a track-sized array.
// AVAssetReader applies the edit list while cursor positions use media time.
@interface KavioPresentation : NSObject
@property(nonatomic, readonly) CMTime first, next;
@property(nonatomic, readonly) BOOL finished;
- (instancetype)initWithTrack:(AVAssetTrack *)track;
- (CMTime)advance;
@end

@implementation KavioPresentation {
  AVSampleCursor *_cursor;
  CMTime _origin;
}
- (instancetype)initWithTrack:(AVAssetTrack *)track {
  if (!(self=[super init])) return nil;
  CMTime mediaStart=kCMTimeZero;
  _first=track.timeRange.start;
  BOOL found=NO;
  for (AVAssetTrackSegment *segment in track.segments) {
    // One origin can represent leading gaps, but not a mid-stream edit.
    if (found) {
      fprintf(stderr, "KAVIO_VT_ERROR: multiple presentation edits require a flattened track\n");
      return nil;
    }
    if (segment.isEmpty) continue;
    found=YES;
    mediaStart=segment.timeMapping.source.start;
    _first=segment.timeMapping.target.start;
  }
  _cursor=[track makeSampleCursorWithPresentationTimeStamp:mediaStart];
  if (!_cursor) return nil;
  _origin=_cursor.presentationTimeStamp;
  if (!CMTIME_IS_NUMERIC(_origin) || !CMTIME_IS_NUMERIC(_first) ||
      !CMTIME_IS_NUMERIC(track.timeRange.duration) ||
      CMTimeCompare(track.timeRange.duration,kCMTimeZero)<=0) return nil;
  _next=_first;
  return self;
}
- (CMTime)advance {
  if (_finished) return kCMTimeInvalid;
  CMTime previous=_next;
  // The track time range can be rounded past the final sample. Keep the
  // cursor's final sample interval instead, including its VFR duration.
  CMTime duration=_cursor.currentSampleDuration;
  _finished=[_cursor stepInPresentationOrderByCount:1]!=1;
  if (_finished) {
    if (!CMTIME_IS_NUMERIC(duration) || CMTimeCompare(duration,kCMTimeZero)<=0) {
      return kCMTimeInvalid;
    }
    _next=CMTimeAdd(previous,duration);
  } else {
    _next=CMTimeAdd(_first,CMTimeSubtract(_cursor.presentationTimeStamp,_origin));
  }
  if (!CMTIME_IS_NUMERIC(_next) || CMTimeCompare(_next,previous)<=0) {
    return kCMTimeInvalid;
  }
  return _next;
}
@end

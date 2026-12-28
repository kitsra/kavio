#import "device-video.h"
#import "../apple/kavio-vt-presentation.h"
#import "../apple/kavio-vt-orientation.h"
#import <AVFoundation/AVFoundation.h>
#import <VideoToolbox/VideoToolbox.h>
#import <IOSurface/IOSurface.h>

static void require(BOOL ok, NSString *message) {
    if (!ok) {
        fprintf(stderr, "Metal video: %s\n", message.UTF8String);
        exit(1);
    }
}

enum { MaxLoopEntries = 120 };
static const uint64_t MaxLoopCacheBytes = 128ull * 1024 * 1024;

@implementation KavioLoopCacheBudget {
    NSMutableDictionary<NSValue *, NSArray<NSNumber *> *> *_entries;
    uint64_t _bytes;
}

- (instancetype)init {
    if ((self = [super init])) _entries = [NSMutableDictionary dictionary];
    return self;
}

- (BOOL)retainPixelBuffer:(CVPixelBufferRef)pixel {
    NSValue *key = [NSValue valueWithPointer:pixel];
    NSArray<NSNumber *> *entry = _entries[key];
    if (entry) {
        _entries[key] = @[@(entry[0].unsignedIntegerValue + 1), entry[1]];
        return YES;
    }
    IOSurfaceRef surface = CVPixelBufferGetIOSurface(pixel);
    uint64_t bytes = surface ? IOSurfaceGetAllocSize(surface) : 0;
    if (!bytes || bytes > MaxLoopCacheBytes - _bytes) return NO;
    _entries[key] = @[@1, @(bytes)];
    _bytes += bytes;
    return YES;
}

- (void)releasePixelBuffer:(CVPixelBufferRef)pixel {
    NSValue *key = [NSValue valueWithPointer:pixel];
    NSArray<NSNumber *> *entry = _entries[key];
    if (!entry) return;
    NSUInteger count = entry[0].unsignedIntegerValue;
    if (count > 1) {
        _entries[key] = @[@(count - 1), entry[1]];
        return;
    }
    _bytes -= entry[1].unsignedLongLongValue;
    [_entries removeObjectForKey:key];
}
@end

// Decode order may lead presentation order by a GOP of B pictures.
// Bound retained surfaces even for corrupt or adversarial timelines.
enum { MaxPending = 18 };
typedef struct {
    BOOL occupied;
    dispatch_semaphore_t ready;
    CMTime expected;
    CVPixelBufferRef pixel;
} DecodeSlot;

typedef struct {
    uint32_t index;
    CVPixelBufferRef pixel;
    __strong id<MTLTexture> texture;
} LoopEntry;

static void receiveFrame(void *context, void *token, OSStatus status,
                         VTDecodeInfoFlags flags, CVImageBufferRef image,
                         CMTime pts, CMTime duration) {
    DecodeSlot *slot = token;
    if (status == noErr && image && !(flags & kVTDecodeInfo_FrameDropped) &&
        CMTIME_IS_NUMERIC(pts) && CMTimeCompare(pts, slot->expected) == 0) {
        slot->pixel = CVPixelBufferRetain(image);
    }
    dispatch_semaphore_signal(slot->ready);
}

@implementation KavioDeviceVideo {
    AVAssetReader *_reader;
    AVAssetReaderTrackOutput *_track;
    VTDecompressionSessionRef _decoder;
    DecodeSlot _slots[MaxPending];
    uint32_t _depth, _pendingLimit, _submitted, _consumed;
    KavioPresentation *_clock;
    CMTimeScale _rate;
    uint32_t _lastRequest;
    id<MTLDevice> _device;
    MTLTextureDescriptor *_desc;
    CVPixelBufferRef _held;
    id<MTLTexture> _texture;
    KavioLoopCacheBudget *_loopCacheBudget;
    LoopEntry _loopEntries[MaxLoopEntries];
    uint32_t _loopStart, _loopEnd, _loopCount;
    BOOL _loopEnabled;
}

- (instancetype)initWithPath:(NSString *)path fps:(double)fps device:(id<MTLDevice>)device
             loopCacheBudget:(KavioLoopCacheBudget *)loopCacheBudget {
    if (!(self = [super init])) return nil;
    require(path.isAbsolutePath && isfinite(fps) && fps >= 1 && fps <= 240, @"invalid local input");
    _device = device;
    _loopCacheBudget = loopCacheBudget;
    _rate = (CMTimeScale)llround(fps * 1000000);
    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:path]
        options:@{AVURLAssetReferenceRestrictionsKey:@(AVAssetReferenceRestrictionForbidAll)}];
    NSArray *tracks = [asset tracksWithMediaType:AVMediaTypeVideo];
    require(tracks.count == 1, @"expected one video track");
    AVAssetTrack *track = tracks.firstObject;
    _clock = [[KavioPresentation alloc] initWithTrack:track];
    require(_clock != nil, @"missing video presentation clock");
    CMVideoFormatDescriptionRef fmt = (__bridge CMVideoFormatDescriptionRef)track.formatDescriptions.firstObject;
    FourCharCode codec = fmt ? CMVideoFormatDescriptionGetCodecType(fmt) : 0;
    require(codec == kCMVideoCodecType_H264 || codec == kCMVideoCodecType_HEVC, @"expected H.264 or HEVC");
    CMVideoDimensions coded = CMVideoFormatDescriptionGetDimensions(fmt);
    require(coded.width>0 && coded.height>0 && coded.width<=3840 && coded.height<=3840 &&
            coded.width*coded.height<=3840*2160, @"coded dimensions exceed UHD");
    NSUInteger w = coded.width, h = coded.height;
    require(track.naturalSize.width == w && track.naturalSize.height == h,
            @"display dimensions must match coded dimensions");
    NSInteger turns = KavioQuarterTurns(track.preferredTransform,w,h);
    require(turns >= 0, @"unsupported video rotation or display transform");
    _quarterTurns = (NSUInteger)turns;
    _sourceWidth = turns % 2 ? h : w;
    _sourceHeight = turns % 2 ? w : h;
    _pendingLimit = MaxPending;
    _depth = w*h > 1920*1080 ? 2 : 4;
    for (unsigned i=0; i<MaxPending; i++) _slots[i].ready = dispatch_semaphore_create(0);
    _desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                              width:w height:h mipmapped:NO];
    _desc.usage = MTLTextureUsageShaderRead;
    _desc.storageMode = MTLStorageModeShared;


    NSError *error = nil;
    _reader = [[AVAssetReader alloc] initWithAsset:asset error:&error];
    _track = [[AVAssetReaderTrackOutput alloc] initWithTrack:track outputSettings:nil];
    _track.alwaysCopiesSampleData = NO;
    require([_reader canAddOutput:_track], @"cannot read compressed video");
    [_reader addOutput:_track];
    require([_reader startReading], @"reader start failed");

    NSDictionary *spec = @{(id)kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder:@YES};
    NSDictionary *attrs = @{(id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA),
                            (id)kCVPixelBufferIOSurfacePropertiesKey:@{},
                            (id)kCVPixelBufferMetalCompatibilityKey:@YES};
    VTDecompressionOutputCallbackRecord callback = { receiveFrame, NULL };
    require(VTDecompressionSessionCreate(NULL, fmt, (__bridge CFDictionaryRef)spec,
            (__bridge CFDictionaryRef)attrs, &callback, &_decoder) == noErr, @"hardware decoder unavailable");
    CFTypeRef hardware = NULL;
    require(VTSessionCopyProperty(_decoder, kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder,
            NULL, &hardware) == noErr && hardware && CFEqual(hardware, kCFBooleanTrue), @"decoder is not hardware");
    CFRelease(hardware);
    return self;
}

// The sink has reserved the nominal queue and one held picture. Give
// each cropped stream a fixed share of the remaining raw BGRA budget.
- (void)limitCropReorderBytes:(uint64_t)bytes {
    uint64_t frameBytes = 4ull * _desc.width * _desc.height;
    _pendingLimit = (uint32_t)MIN(MaxPending, _depth + 1 + bytes / frameBytes);
}

// Feed compressed packets in decode order. Select the corresponding callback
// by presentation time, never by submission or callback order. Only expand
// beyond the normal prefetch depth when the next picture is still missing.
- (DecodeSlot *)nextSlot {
    DecodeSlot *next = NULL;
    for (unsigned i=0; i<MaxPending; i++)
        if (_slots[i].occupied && CMTimeCompare(_slots[i].expected,_clock.next)==0) next = &_slots[i];
    while (!next || _submitted - _consumed < _depth) @autoreleasepool {
        require(_submitted - _consumed < _pendingLimit, @"video reorder window exceeds reserved surfaces");
        CMSampleBufferRef sample = [_track copyNextSampleBuffer];
        if (!sample) {
            require(_reader.status == AVAssetReaderStatusCompleted, @"compressed reader failed");
            require(next != NULL, @"video ended before requested frame");
            break;
        }
        if (!CMSampleBufferGetNumSamples(sample)) { CFRelease(sample); continue; }
        CMTime pts = CMSampleBufferGetOutputPresentationTimeStamp(sample);
        require(CMTIME_IS_NUMERIC(pts) && CMTimeCompare(pts,_clock.next)>=0,
                @"invalid or late presentation timestamp");
        DecodeSlot *slot = NULL;
        for (unsigned i=0; i<MaxPending; i++) {
            require(!_slots[i].occupied || CMTimeCompare(_slots[i].expected,pts)!=0, @"duplicate presentation timestamp");
            if (!_slots[i].occupied) slot = &_slots[i];
        }
        require(slot != NULL, @"no available decode slot");
        slot->occupied = YES;
        if (CMTimeCompare(pts,_clock.next)==0) next = slot;
        slot->expected = pts;
        OSStatus status = VTDecompressionSessionDecodeFrame(_decoder, sample,
            kVTDecodeFrame_EnableAsynchronousDecompression, slot, NULL);
        CFRelease(sample);
        require(status == noErr, @"hardware frame submission failed");
        _submitted++;
    }
    return next;
}

- (void)configureForwardLoopFrom:(uint32_t)start to:(uint32_t)end {
    require(!_loopEnabled && end > start && end - start <= MaxLoopEntries,
            @"invalid forward video loop range");
    _loopEnabled = YES;
    _loopStart = start;
    _loopEnd = end;
}

- (id<MTLTexture>)decodeTextureAtIndex:(uint32_t)index {
    require(index <= 216000 && index >= _lastRequest, @"invalid source clock");
    _lastRequest = index;
    CMTime target = CMTimeAdd(_clock.first, CMTimeMake((int64_t)index * 1000000, _rate));
    require(!_clock.finished || CMTimeCompare(target,_clock.next)<0, @"video ended before requested frame");
    if (_texture && (_clock.finished || CMTimeCompare(target,_clock.next)<0)) return _texture;
    _texture = nil;
    if (_held) { CVPixelBufferRelease(_held); _held = NULL; }
    while (!_clock.finished && CMTimeCompare(_clock.next,target)<=0) {
        DecodeSlot *slot = [self nextSlot];
        require(dispatch_semaphore_wait(slot->ready,dispatch_time(DISPATCH_TIME_NOW,10LL*NSEC_PER_SEC)) == 0 &&
                slot->pixel, @"missing or mistimed hardware frame");
        CMTime cutoff = [_clock advance];
        require(CMTIME_IS_NUMERIC(cutoff), @"invalid presentation interval");
        if (_clock.finished || CMTimeCompare(_clock.next,target)>0) _held = slot->pixel;
        else CVPixelBufferRelease(slot->pixel);
        slot->pixel = NULL;
        slot->occupied = NO;
        _consumed++;
    }
    require(CMTimeCompare(target,_clock.next)<0, @"video ended before requested frame");
    require(_held != NULL, @"no picture at requested time");
    IOSurfaceRef surface = CVPixelBufferGetIOSurface(_held);
    require(surface && CVPixelBufferGetPixelFormatType(_held) == kCVPixelFormatType_32BGRA &&
            CVPixelBufferGetWidth(_held) == _desc.width && CVPixelBufferGetHeight(_held) == _desc.height,
            @"invalid decoder surface");
    _texture = [_device newTextureWithDescriptor:_desc iosurface:surface plane:0];
    require(_texture && _texture.iosurface == surface, @"decoder IOSurface import failed");
    return _texture;
}

- (LoopEntry *)cachedEntryAtIndex:(uint32_t)index {
    if (index < _loopStart) return NULL;
    uint32_t offset = index - _loopStart;
    return offset < _loopCount ? &_loopEntries[offset] : NULL;
}

- (void)cacheCurrentAtIndex:(uint32_t)index texture:(id<MTLTexture>)texture {
    require(_loopCount < MaxLoopEntries && _held && texture, @"loop cache entry limit exceeded");
    require([_loopCacheBudget retainPixelBuffer:_held], @"loop cache exceeds 128 MiB retained surface limit");
    LoopEntry *entry = &_loopEntries[_loopCount++];
    entry->index = index;
    entry->pixel = CVPixelBufferRetain(_held);
    entry->texture = texture;
}

- (id<MTLTexture>)textureAtIndex:(uint32_t)index {
    if (!_loopEnabled) return [self decodeTextureAtIndex:index];
    require(index >= _loopStart && index < _loopEnd, @"loop request outside declared source range");
    LoopEntry *cached = [self cachedEntryAtIndex:index];
    if (cached) return cached->texture;
    require(_loopCount || index == _loopStart,
            @"forward loop must begin at its declared source start");
    uint32_t next = _loopCount ? _loopEntries[_loopCount - 1].index + 1 : _loopStart;
    require(index >= next, @"non-sequential loop cache request");
    for (uint32_t current=next; current<=index; current++) {
        id<MTLTexture> texture = [self decodeTextureAtIndex:current];
        [self cacheCurrentAtIndex:current texture:texture];
    }
    return [self cachedEntryAtIndex:index]->texture;
}

- (void)close {
    if (!_decoder) return;
    [_reader cancelReading];
    VTDecompressionSessionWaitForAsynchronousFrames(_decoder);
    VTDecompressionSessionInvalidate(_decoder);
    CFRelease(_decoder);
    _decoder = NULL;
    _texture = nil;
    if (_held) CVPixelBufferRelease(_held);
    for (uint32_t i=0; i<_loopCount; i++) {
        [_loopCacheBudget releasePixelBuffer:_loopEntries[i].pixel];
        CVPixelBufferRelease(_loopEntries[i].pixel);
        _loopEntries[i].pixel = NULL;
        _loopEntries[i].texture = nil;
    }
    _loopCount = 0;
    for (unsigned i=0; i<MaxPending; i++)
        if (_slots[i].pixel) CVPixelBufferRelease(_slots[i].pixel);
}
- (void)dealloc { [self close]; }
@end

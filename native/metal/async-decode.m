// Experimental only. Decodes H.264 or SDR HEVC Main into an IOSurface-backed CVPixelBuffer and
// composites it through Metal without locking or copying the decoded pixels.
#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <dispatch/dispatch.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#import <VideoToolbox/VideoToolbox.h>
#import "../apple/kavio-vt-format.h"
#import "../apple/kavio-vt-orientation.h"
#import "../apple/kavio-vt-presentation.h"

typedef struct { CVPixelBufferRef pixel; OSStatus status; CMTime pts, expected; BOOL occupied; dispatch_semaphore_t ready; } Slot;
static void fail(NSString *message) { fprintf(stderr, "KAVIO_VT_METAL_ERROR: %s\n", message.UTF8String); exit(2); }
static void decoded(void *ref, void *source, OSStatus status, VTDecodeInfoFlags flags, CVImageBufferRef image, CMTime pts, CMTime duration) {
  (void)flags; (void)duration;
  Slot *slot = source ? source : ref;
  slot->status = status;
  slot->pts = pts;
  if (status == noErr && image && !slot->pixel) slot->pixel = CVPixelBufferRetain(image);
  else if (status == noErr) slot->status = kVTInvalidSessionErr;
  if (source) dispatch_semaphore_signal(slot->ready);
}

static id<MTLCommandBuffer> composite(CVPixelBufferRef pixel, CVMetalTextureCacheRef cache, id<MTLCommandQueue> queue, id<MTLRenderPipelineState> pipeline, id<MTLTexture> target, NSUInteger sourceWidth, NSUInteger sourceHeight, uint32_t turns) {
  CVMetalTextureRef metalImage = NULL;
  if (CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, cache, pixel, NULL, MTLPixelFormatBGRA8Unorm, sourceWidth, sourceHeight, 0, &metalImage) != kCVReturnSuccess) fail(@"CVMetalTextureCache image");
  CVPixelBufferRetain(pixel);
  id<MTLCommandBuffer> command = [queue commandBuffer];
  MTLRenderPassDescriptor *pass = [MTLRenderPassDescriptor renderPassDescriptor];
  pass.colorAttachments[0].texture = target; pass.colorAttachments[0].loadAction = MTLLoadActionDontCare; pass.colorAttachments[0].storeAction = MTLStoreActionStore;
  id<MTLRenderCommandEncoder> encoder = [command renderCommandEncoderWithDescriptor:pass];
  [encoder setRenderPipelineState:pipeline]; [encoder setFragmentTexture:CVMetalTextureGetTexture(metalImage) atIndex:0]; [encoder setFragmentBytes:&turns length:sizeof(turns) atIndex:0]; [encoder drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3]; [encoder endEncoding];
  [command addCompletedHandler:^(id<MTLCommandBuffer> ignored) { (void)ignored; CFRelease(metalImage); CVPixelBufferRelease(pixel); }];
  [command commit];
  return command;
}

static void finish(id<MTLCommandBuffer> command) {
  if (!command) return;
  [command waitUntilCompleted];
  if (command.status != MTLCommandBufferStatusCompleted) fail(@"Metal compositing failed");
}

// Callbacks can arrive in any order. The reader retires slots in presentation order,
// validating their presentation timestamps before recycling a single slot.
static void consume(Slot *slot, id<MTLCommandBuffer> __strong *pending, id<MTLTexture> target,
                    CVMetalTextureCacheRef cache, id<MTLCommandQueue> queue,
                    id<MTLRenderPipelineState> pipeline, NSUInteger width, NSUInteger height,
                    NSUInteger sourceWidth, NSUInteger sourceHeight, uint32_t turns,
                    CMTime first, CMTime cutoff, KavioFrameRate rate,
                     NSUInteger *outputFrames,
                    BOOL verify, BOOL rgba, NSMutableData *readback, NSUInteger *readbacks) {
  if (dispatch_semaphore_wait(slot->ready, dispatch_time(DISPATCH_TIME_NOW, 10LL*NSEC_PER_SEC)))
    fail(@"timed out waiting for VideoToolbox");
  if (slot->status != noErr || !slot->pixel || !CMTIME_IS_NUMERIC(slot->pts) ||
      CMTimeCompare(slot->pts, slot->expected) != 0) fail(@"missing or reordered frame");
  if (!CVPixelBufferGetIOSurface(slot->pixel) ||
      CVPixelBufferGetWidth(slot->pixel) != sourceWidth || CVPixelBufferGetHeight(slot->pixel) != sourceHeight)
    fail(@"incompatible decoded surface");
  if (!CMTIME_IS_NUMERIC(cutoff) || CMTimeCompare(cutoff, slot->expected) <= 0)
    fail(@"invalid active VideoToolbox picture interval");
  // Repeated grid samples reuse a single Metal pass and readback. A
  // skipped source frame needs neither, even when it is a decode reference.
  BOOL painted = NO;
  while (true) {
    CMTime grid = KavioGridTime(*outputFrames, rate);
    if (!CMTIME_IS_NUMERIC(grid)) fail(@"output frame clock overflow");
    if (CMTimeCompare(grid, CMTimeSubtract(cutoff,first)) >= 0) break;
    if (CMTimeCompare(grid, CMTimeSubtract(slot->expected,first)) < 0)
      fail(@"output frame clock preceded active picture");
    if (!painted) {
      finish(*pending);
      *pending = composite(slot->pixel,cache,queue,pipeline,target,sourceWidth,sourceHeight,turns);
      if (verify || rgba) {
        finish(*pending);
        [target getBytes:readback.mutableBytes bytesPerRow:width * 4
              fromRegion:MTLRegionMake2D(0,0,width,height) mipmapLevel:0];
        (*readbacks)++;
      }
      painted = YES;
    }
    if ((verify || rgba) && fwrite(readback.bytes,4,width*height,stdout) != width*height)
      fail(@"frame output closed");
    (*outputFrames)++;
  }
  CVPixelBufferRelease(slot->pixel);
  slot->pixel = NULL;
  slot->occupied = NO;
}

static NSString *shaderSource(void) {
  return @"#include <metal_stdlib>\nusing namespace metal;\n"
         "struct V { float4 p [[position]]; float2 uv; };\n"
         "vertex V v(uint id [[vertex_id]]) { float2 p[3]={float2(-1,-1),float2(3,-1),float2(-1,3)}; V o; o.p=float4(p[id],0,1); o.uv=float2((p[id].x+1)*.5,(1-p[id].y)*.5); return o; }\n"
         "fragment float4 f(V in [[stage_in]], texture2d<float> input [[texture(0)]], constant uint &turns [[buffer(0)]]) { constexpr sampler s(address::clamp_to_edge, filter::linear); float2 uv=in.uv; if(turns==1) uv=float2(in.uv.y,1.0-in.uv.x); else if(turns==2) uv=float2(1.0-in.uv.x,1.0-in.uv.y); else if(turns==3) uv=float2(1.0-in.uv.y,in.uv.x); return input.sample(s,uv); }";
}

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    NSUInteger firstFrame;
    BOOL header;
    if (!KavioFirstFrame(&argc, argv, &firstFrame, &header)) fail(@"invalid --first-frame");
    BOOL verify = NO, asynchronous = NO, rgba = NO;
    if (argc < 9 || argc > 12 || strcmp(argv[1], "--input") || strcmp(argv[3], "--width") || strcmp(argv[5], "--height") || strcmp(argv[7], "--fps")) fail(@"usage: --input <file> --width <pixels> --height <pixels> --fps <fps> [--async] [--verify|--rgba] [[--window-header] --first-frame N]");
    for (int i = 9; i < argc; i++) { if (!strcmp(argv[i], "--verify")) verify = YES; else if (!strcmp(argv[i], "--async")) asynchronous = YES; else if (!strcmp(argv[i], "--rgba")) rgba = YES; else fail(@"unknown option"); }
    if (verify && rgba) fail(@"--verify and --rgba cannot be combined");
    NSString *path = [NSString stringWithUTF8String:argv[2]];
    const NSUInteger width = strtoul(argv[4], NULL, 10), height = strtoul(argv[6], NULL, 10);
    KavioFrameRate outputRate;
    if (![path isAbsolutePath] || ![[NSFileManager defaultManager] isReadableFileAtPath:path] || !width || !height || width > 3840 || height > 3840 || width > NSUIntegerMax / height || width * height > 8294400 || !KavioParseFrameRate(argv[8], &outputRate)) fail(@"invalid arguments");

    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    id<MTLCommandQueue> queue = [device newCommandQueue];
    NSError *error = nil;
    id<MTLLibrary> library = [device newLibraryWithSource:shaderSource() options:nil error:&error];
    if (!device || !queue || !library) fail([NSString stringWithFormat:@"Metal setup: %@", error]);
    MTLRenderPipelineDescriptor *descriptor = [MTLRenderPipelineDescriptor new];
    descriptor.vertexFunction = [library newFunctionWithName:@"v"];
    descriptor.fragmentFunction = [library newFunctionWithName:@"f"];
    const MTLPixelFormat targetFormat = rgba ? MTLPixelFormatRGBA8Unorm : MTLPixelFormatBGRA8Unorm;
    descriptor.colorAttachments[0].pixelFormat = targetFormat;
    id<MTLRenderPipelineState> pipeline = [device newRenderPipelineStateWithDescriptor:descriptor error:&error];
    if (!pipeline) fail([NSString stringWithFormat:@"Metal pipeline: %@", error]);
    CVMetalTextureCacheRef cache = NULL;
    if (CVMetalTextureCacheCreate(kCFAllocatorDefault, NULL, device, NULL, &cache) != kCVReturnSuccess) fail(@"Metal texture cache");
    MTLTextureDescriptor *targetDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:targetFormat width:width height:height mipmapped:NO];
    targetDesc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
    targetDesc.storageMode = (verify || rgba) ? MTLStorageModeShared : MTLStorageModePrivate;
    // Readbacks are serialized by consume(), so one frame-sized buffer is
    // sufficient for the whole helper lifetime.
    NSMutableData *readback = (verify || rgba) ? [NSMutableData dataWithLength:width * height * 4] : nil;
    if ((verify || rgba) && !readback) fail(@"cannot allocate readback scratch");
    // Bound the number of submitted samples and GPU resources separately.
    // The full-resolution 4K case uses a smaller queue to limit memory.
    const NSUInteger depth = !asynchronous ? 1 : (width*height > 2073600 ? 2 : 4);
    const NSUInteger pendingLimit = KavioPendingLimit(width,height,depth);
    Slot slots[KavioMaxPending] = {0};
    for (NSUInteger i=0; i<pendingLimit; ++i) slots[i].ready = dispatch_semaphore_create(0);
    id<MTLCommandBuffer> commands[4] = {nil};
    id<MTLTexture> targets[4] = {nil};
    for (NSUInteger i=0; i<depth; ++i) {
      targets[i] = [device newTextureWithDescriptor:targetDesc];
      if (!targets[i]) fail(@"cannot allocate Metal target");
    }

    AVURLAsset *asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:path] options:@{AVURLAssetReferenceRestrictionsKey:@(AVAssetReferenceRestrictionForbidAll)}];
    NSArray *tracks = [asset tracksWithMediaType:AVMediaTypeVideo];
    if (tracks.count != 1) fail(@"exactly one video track required");
    AVAssetTrack *track = tracks.firstObject;
    CMVideoFormatDescriptionRef format = (__bridge CMVideoFormatDescriptionRef)track.formatDescriptions.firstObject;
    if (track.formatDescriptions.count != 1) fail(@"expected a single stable compressed format");
    NSString *formatError = KavioStandaloneCompressedFormatError(format);
    if (formatError) fail(formatError);
    CMVideoDimensions coded = CMVideoFormatDescriptionGetDimensions(format);
    if (coded.width <= 0 || coded.height <= 0) fail(@"invalid coded video dimensions");
    NSInteger quarterTurns = KavioQuarterTurns(track.preferredTransform, coded.width, coded.height);
    if (quarterTurns < 0) fail(@"preferredTransform must be an unmirrored quarter-turn");
    const NSUInteger sourceWidth = (NSUInteger)coded.width, sourceHeight = (NSUInteger)coded.height;
    const NSUInteger displayWidth = (quarterTurns & 1) ? sourceHeight : sourceWidth;
    const NSUInteger displayHeight = (quarterTurns & 1) ? sourceWidth : sourceHeight;
    if (displayWidth != width || displayHeight != height) fail(@"display dimensions must match layer");
    AVAssetReader *reader = [[AVAssetReader alloc] initWithAsset:asset error:&error];
    AVAssetReaderTrackOutput *output = [[AVAssetReaderTrackOutput alloc] initWithTrack:track outputSettings:nil];
    output.alwaysCopiesSampleData = NO;
    if (!reader || ![reader canAddOutput:output]) fail(@"AVAssetReader setup");
    [reader addOutput:output]; if (![reader startReading]) fail(reader.error.localizedDescription);

    VTDecompressionSessionRef session = NULL;
    NSUInteger completed = 0, sourceFrames = 0, outputFrames = firstFrame, gpuReadbacks = 0;
    KavioPresentation *clock = [[KavioPresentation alloc] initWithTrack:track];
    if (!clock) fail(@"missing presentation clock");
    BOOL eof = NO;
    while (!eof || completed < sourceFrames) { @autoreleasepool {
      Slot *next = NULL, *empty = NULL;
      for (NSUInteger i=0; i<pendingLimit; ++i) {
        if (!slots[i].occupied) empty = &slots[i];
        else if (!clock.finished && CMTimeCompare(slots[i].expected,clock.next)==0) next = &slots[i];
      }
      // The callback slots hold decoded pictures. Keep only the original
      // depth of GPU targets and reuse them in presentation order.
      if (next && (eof || sourceFrames-completed >= depth)) {
        const NSUInteger i = completed % depth;
        CMTime cutoff = [clock advance];
        consume(next, &commands[i], targets[i], cache, queue, pipeline, width, height,
                sourceWidth, sourceHeight, (uint32_t)quarterTurns,
                clock.first, cutoff, outputRate, &outputFrames, verify, rgba, readback, &gpuReadbacks);
        completed++;
        continue;
      }
      if (eof) fail(@"missing presentation timestamp at decoder drain");
      if (!empty) fail(@"VideoToolbox reorder window exceeds reserved surfaces");
      CMSampleBufferRef sample = [output copyNextSampleBuffer];
      if (!sample) {
        if (!session || !sourceFrames || VTDecompressionSessionWaitForAsynchronousFrames(session) != noErr)
          fail(@"decoder drain failed");
        eof = YES;
        continue;
      }
      if (CMSampleBufferGetNumSamples(sample) == 0) { CFRelease(sample); continue; }
      CMTime pts = CMSampleBufferGetOutputPresentationTimeStamp(sample);
      if (clock.finished || !CMTIME_IS_NUMERIC(pts) || CMTimeCompare(pts,clock.next)<0)
        fail(@"invalid or late presentation timestamp");
      for (NSUInteger i=0; i<pendingLimit; ++i)
        if (slots[i].occupied && CMTimeCompare(slots[i].expected,pts)==0)
          fail(@"duplicate presentation timestamp");
      if (!session) {
        NSDictionary *spec = @{(__bridge NSString *)kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder:@YES};
        NSDictionary *attributes = @{(__bridge NSString *)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA), (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey:@{}};
        VTDecompressionOutputCallbackRecord callback = {decoded, NULL};
        if (VTDecompressionSessionCreate(kCFAllocatorDefault, format, (__bridge CFDictionaryRef)spec, (__bridge CFDictionaryRef)attributes, &callback, &session) != noErr) { CFRelease(sample); fail(@"VideoToolbox session"); }
        CFTypeRef hardware = NULL;
        if (VTSessionCopyProperty(session, kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder, kCFAllocatorDefault, &hardware) != noErr || !hardware || !CFBooleanGetValue(hardware)) { if (hardware) CFRelease(hardware); CFRelease(sample); fail(@"hardware decode unavailable"); }
        CFRelease(hardware);
        if (header && !KavioWriteWindowHeader(firstFrame)) fail(@"window header write failed");
      }
      Slot *slot = empty;
      slot->occupied = YES;
      slot->status = noErr;
      slot->pixel = NULL;
      slot->expected = pts;
      VTDecodeFrameFlags flags = asynchronous ? kVTDecodeFrame_EnableAsynchronousDecompression : 0;
      OSStatus status = VTDecompressionSessionDecodeFrame(session, sample, flags, slot, NULL);
      CFRelease(sample);
      if (status != noErr) fail(@"VideoToolbox submission failed");
      sourceFrames++;
    }}
    if (!clock.finished) fail(@"incomplete presentation sequence");
    for (NSUInteger i=0; i<depth; ++i) finish(commands[i]);
    if (fflush(stdout)) fail(@"frame output closed");
    if (reader.status != AVAssetReaderStatusCompleted) fail(@"reader did not complete");
    VTDecompressionSessionInvalidate(session); CFRelease(session); CFRelease(cache);
    fprintf(stderr, "{\"backend\":\"videotoolbox-metal\",\"hardware\":true,\"frames\":%lu,\"sourceFrames\":%lu,\"iosurfaces\":%lu,\"cpu_pixel_locks\":0,\"gpu_readbacks\":%lu,\"depth\":%lu}\n", (unsigned long)(outputFrames - firstFrame), (unsigned long)sourceFrames, (unsigned long)sourceFrames, (unsigned long)gpuReadbacks, (unsigned long)depth);
  }
  return 0;
}

#import <AVFoundation/AVFoundation.h>
#import <Metal/Metal.h>
#import <VideoToolbox/VideoToolbox.h>
#import <CoreVideo/CoreVideo.h>
#import <unistd.h>
#import <math.h>
#import "device-video.h"

#define CHECK(test, ...) do { if (!(test)) { NSLog(__VA_ARGS__); exit(1); } } while (0)
typedef struct {
    uint32_t w, h, offset, solid;
    float transform[7];
    uint32_t maskMode;
    float maskOpacity;
    float color[8];
    float wash[5];
    uint32_t blend;
    uint32_t revealMode;
    float reveal[4];
} Layer;
_Static_assert(sizeof(Layer) == 128, "Metal layer layout");

typedef struct {
    uint32_t pad, radii[3];
} BlurSpec;

static id<MTLComputePipelineState> makePipeline(id<MTLDevice> device, id<MTLLibrary> lib, NSString *name) {
    NSError *error = nil;
    id<MTLFunction> fn = [lib newFunctionWithName:name];
    CHECK(fn, @"missing kernel %@", name);
    id<MTLComputePipelineState> state = [device newComputePipelineStateWithFunction:fn error:&error];
    CHECK(state, @"blur pipeline %@: %@",name,error);
    return state;
}

static void boxPass(id<MTLCommandBuffer> cb, id<MTLComputePipelineState> pipeline,
                    id<MTLTexture> src, id<MTLTexture> dst, uint32_t radius) {
    id<MTLComputeCommandEncoder> pass = [cb computeCommandEncoder];
    [pass setComputePipelineState:pipeline];
    [pass setTexture:src atIndex:0];
    [pass setTexture:dst atIndex:1];
    [pass setBytes:&radius length:sizeof(radius) atIndex:0];
    [pass dispatchThreads:MTLSizeMake(dst.width,dst.height,1) threadsPerThreadgroup:MTLSizeMake(16,16,1)];
    [pass endEncoding];
}

static void readExact(void *dst, size_t bytes) {
    CHECK(fread(dst, 1, bytes, stdin) == bytes, @"truncated Rust scene stream");
}

static void copyFrame(CVPixelBufferRef src, CVPixelBufferRef dst, size_t w, size_t h) {
    CHECK(!CVPixelBufferLockBaseAddress(src, kCVPixelBufferLock_ReadOnly), @"source lock");
    CHECK(!CVPixelBufferLockBaseAddress(dst, 0), @"destination lock");
    for (size_t y=0; y<h; y++)
        memcpy((char *)CVPixelBufferGetBaseAddress(dst)+y*CVPixelBufferGetBytesPerRow(dst),
               (char *)CVPixelBufferGetBaseAddress(src)+y*CVPixelBufferGetBytesPerRow(src), w*4);
    CVPixelBufferUnlockBaseAddress(dst, 0);
    CVPixelBufferUnlockBaseAddress(src, kCVPixelBufferLock_ReadOnly);
}

int main(int argc, char **argv) {
  @autoreleasepool {
    if (argc == 2 && !strcmp(argv[1],"--protocol-version")) {
        fputs("kavio-metal-protocol=12\n",stdout);
        return 0;
    }
    CHECK(argc == 3 || argc == 4, @"expected mode, output path and optional FPS");
    // Three arguments retain the static benchmark protocol.
    BOOL streaming = argc == 4;
    int fps = streaming ? atoi(argv[3]) : 30;
    CHECK(fps > 0 && fps <= 120, @"invalid FPS");
    BOOL rgb = !strcmp(argv[1],"rgb");
    BOOL raw = !strcmp(argv[1],"raw"), copy = !strcmp(argv[1],"copy");
    BOOL hevc = !strcmp(argv[1],"shared-hevc");
    BOOL encode = hevc || copy || !strcmp(argv[1],"shared");
    CHECK(rgb || raw || encode || !strcmp(argv[1],"draw"), @"unsupported mode");
    uint32_t header[5];
    readExact(header, sizeof(header));
    uint32_t w=header[0], h=header[1], frames=header[2], n=header[3];
    CHECK(w && w<=3840 && h && h<=2160 && n<=32 && frames && frames<=216000, @"invalid dimensions");
    id<MTLDevice> device = MTLCreateSystemDefaultDevice();
    CHECK(device && device.hasUnifiedMemory, @"unified-memory Metal device required");
    id<MTLCommandQueue> queue = [device newCommandQueue];
    NSError *error = nil;
    NSString *dir = [NSProcessInfo.processInfo.arguments[0] stringByDeletingLastPathComponent];
    NSString *source = [NSString stringWithContentsOfFile:[dir stringByAppendingPathComponent:@"composite.metal"]
                                               encoding:NSUTF8StringEncoding error:&error];
    CHECK(source, @"shader source: %@",error);
    CHECK([source containsString:@"#define KAVIO_METAL_SHADER_PROTOCOL 13"], @"shader protocol mismatch; rebuild kavio-metal and composite.metal together");
    MTLCompileOptions *opts = [MTLCompileOptions new];
    opts.mathMode = MTLMathModeSafe;
    id<MTLLibrary> lib = [device newLibraryWithSource:source options:opts error:&error];
    CHECK(lib, @"shader: %@",error);
    id<MTLComputePipelineState> pipeline = [device newComputePipelineStateWithFunction:
        [lib newFunctionWithName:@"composite"] error:&error];
    CHECK(queue && pipeline, @"pipeline: %@",error);
    Layer layers[32] = {0};
    // Keep the 128-byte layer ABI within Metal's 4 KiB inline buffer limit.
    // Allocate scratch textures only when a layer actually requests blur.
    id<MTLComputePipelineState> seedPipeline = nil, horizontal = nil, vertical = nil;
    id<MTLTexture> filtered[32] = {nil}, scratchBlur[32] = {nil};
    BlurSpec specs[32] = {0}, previousSpec[32] = {0};
    float previousWash[32][5] = {0};
    KavioDeviceVideo *videos[8] = {nil};
    id<MTLTexture> videoTextures[8] = {nil};
    // Separate focus uniforms keep layer-space effects and matte coordinates
    // independent of the coded picture. Each record is (left, top, x scale, y scale).
    float crops[32][4] = {0}, previousCrop[32][4] = {0};
    enum { FitCover, FitFill, FitContain, FitNone, FitSubject };
    uint32_t turns[32] = {0};
    uint32_t fit[32] = {0}, sourceSize[32][2] = {0};
    uint64_t cropBytes = 0;
    unsigned cropCount = 0;
    unsigned videoCount = 0;
    uint32_t imported = 0;
    KavioLoopCacheBudget *loopCacheBudget = [KavioLoopCacheBudget new];
    NSMutableData *atlas = [NSMutableData dataWithLength:4];
    for (unsigned i=0; i<n; i++) {
        uint32_t spec[3];
        readExact(spec,sizeof(spec));
        Layer *l = &layers[i];
        l->w=spec[0]; l->h=spec[1]; l->offset=(uint32_t)(atlas.length/4); l->solid=!spec[2];
        if (spec[2] == UINT32_MAX) {
            CHECK(streaming && encode && !copy && videoCount<8 && l->w && l->w<=3840 && l->h && l->h<=2160,
                  @"invalid device video");
            uint32_t mode;
            readExact(&mode,sizeof(mode));
            BOOL looped = (mode & 0x100u) != 0;
            fit[i] = mode & ~0x100u;
            CHECK(fit[i]<=FitSubject, @"invalid device fit");
            uint32_t length;
            readExact(&length, sizeof(length));
            CHECK(length && length<=4096, @"invalid path length");
            char path[4096];
            readExact(path,length);
            double sourceFPS;
            readExact(&sourceFPS,sizeof(sourceFPS));
            uint32_t loopStart = 0, loopEnd = 0;
            if (looped) {
                readExact(&loopStart,sizeof(loopStart));
                readExact(&loopEnd,sizeof(loopEnd));
                CHECK(loopEnd > loopStart && loopEnd - loopStart <= 120,
                      @"invalid device video loop range");
            }
            NSString *file = [[NSString alloc] initWithBytes:path length:length encoding:NSUTF8StringEncoding];
            CHECK(file && !memchr(path,0,length), @"invalid local path");
            l->solid = 2;  // Device texture, with offset indexing the texture array.
            l->offset = videoCount;
            KavioDeviceVideo *video = [[KavioDeviceVideo alloc] initWithPath:file fps:sourceFPS device:device
                                                               loopCacheBudget:loopCacheBudget];
            if (looped) [video configureForwardLoopFrom:loopStart to:loopEnd];
            videos[videoCount++] = video;
            turns[i] = (uint32_t)video.quarterTurns;
            if (fit[i]==FitSubject || video.sourceWidth!=l->w || video.sourceHeight!=l->h) {
                sourceSize[i][0] = (uint32_t)video.sourceWidth;
                sourceSize[i][1] = (uint32_t)video.sourceHeight;
                uint64_t pixels = video.sourceWidth * video.sourceHeight;
                cropCount++;
                cropBytes += pixels * 4 * (pixels>1920*1080 ? 3 : 5);
                CHECK(cropBytes <= 256ull*1024*1024, @"VideoToolbox fitted source queues exceed 256 MiB");
            }
            continue;
        }
        CHECK(l->w && l->w<=3840 && l->h && l->h<=2160 &&
              (l->solid || spec[2]==l->w*l->h*4) && atlas.length+spec[2]<=268435460, @"bad surface");
        NSUInteger size = l->solid ? 4 : spec[2];
        [atlas increaseLengthBy:size];
        readExact((char *)atlas.mutableBytes+l->offset*4, size);
    }
    if (cropCount) {
        uint64_t extra = (256ull*1024*1024 - cropBytes) / cropCount;
        for (unsigned i=0; i<n; i++) {
            if (sourceSize[i][0]) [videos[layers[i].offset] limitCropReorderBytes:extra];
        }
    }
    id<MTLBuffer> data = [device newBufferWithBytes:atlas.bytes length:atlas.length options:MTLResourceStorageModeShared];
    CHECK(data, @"surface allocation");
    atlas = nil;
    uint32_t matteBytes = 0, matteOffsets[32];
    for (unsigned i=0; i<32; i++) matteOffsets[i] = UINT32_MAX;
    if (streaming) {
        readExact(&matteBytes, sizeof(matteBytes));
        CHECK(matteBytes <= 64u*1024u*1024u, @"retained matte budget exceeded");
        readExact(matteOffsets, sizeof(uint32_t)*n);
    }
    id<MTLBuffer> mattes = [device newBufferWithLength:MAX((NSUInteger)1, (NSUInteger)matteBytes)
                                                options:MTLResourceStorageModeShared];
    CHECK(mattes, @"retained matte allocation");
    if (streaming && matteBytes) readExact(mattes.contents, matteBytes);
    NSDictionary *attrs = @{
        (id)kCVPixelBufferWidthKey:@(w), (id)kCVPixelBufferHeightKey:@(h),
        (id)kCVPixelBufferPixelFormatTypeKey:@(kCVPixelFormatType_32BGRA),
        (id)kCVPixelBufferIOSurfacePropertiesKey:@{}, (id)kCVPixelBufferMetalCompatibilityKey:@YES
    };
    AVAssetWriter *writer = nil;
    AVAssetWriterInput *input = nil;
    AVAssetWriterInputPixelBufferAdaptor *adaptor = nil;
    if (encode) {
        NSURL *url = [NSURL fileURLWithPath:@(argv[2])];
        CHECK(![NSFileManager.defaultManager fileExistsAtPath:url.path], @"output already exists");
        writer = [AVAssetWriter assetWriterWithURL:url fileType:AVFileTypeMPEG4 error:&error];
        CHECK(writer, @"writer: %@",error);
        NSDictionary *settings = @{
            AVVideoCodecKey:(hevc ? AVVideoCodecTypeHEVC : AVVideoCodecTypeH264), AVVideoWidthKey:@(w), AVVideoHeightKey:@(h),
            AVVideoEncoderSpecificationKey:@{(id)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder:@YES},
            AVVideoCompressionPropertiesKey:@{AVVideoAverageBitRateKey:@8000000, AVVideoAllowFrameReorderingKey:@NO}
        };
        input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:settings];
        adaptor = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input
                                                                              sourcePixelBufferAttributes:attrs];
        CHECK([writer canAddInput:input], @"cannot attach hardware encoder");
        [writer addInput:input];
        CHECK([writer startWriting], @"start: %@",writer.error);
        [writer startSessionAtSourceTime:kCMTimeZero];
        CHECK(adaptor.pixelBufferPool, @"missing encoder pool");
    }
    CVPixelBufferRef scratch = NULL;
    if (!encode || copy) {
        CHECK(!CVPixelBufferCreate(NULL,w,h,kCVPixelFormatType_32BGRA,(__bridge CFDictionaryRef)attrs,&scratch), @"scratch allocation");
    }
    MTLTextureDescriptor *desc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                  width:w height:h mipmapped:NO];
    desc.storageMode=MTLStorageModeShared;
    desc.usage=MTLTextureUsageShaderWrite;
    // A layer can start later than frame zero. Bind a valid fallback texture
    // for inactive array entries, which the shader skips before sampling.
    MTLTextureDescriptor *emptyDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                                                                    width:1 height:1 mipmapped:NO];
    id<MTLTexture> empty = [device newTextureWithDescriptor:emptyDesc];
    CVPixelBufferRef previous = NULL;
    double gpu=0;
    NSMutableData *packed = rgb ? [NSMutableData dataWithLength:(size_t)w*h*3] : nil;
    for (uint32_t frame=0; frame<frames; frame++) @autoreleasepool {
        // The previous command completed before this shared atlas is updated.
        uint8_t redraw = 1;
        if (streaming) readExact(&redraw,1);
        CHECK(redraw || frame>0, @"missing first frame");
        if (!redraw && !encode) continue;
        uint32_t changed = 0;
        if (streaming && redraw) readExact(&changed, sizeof(changed));
        for (unsigned i=0; redraw && i<n; i++) {
            Layer *l = &layers[i];
            readExact(l->transform,sizeof(l->transform));
            readExact(&l->maskMode,sizeof(l->maskMode));
            readExact(&l->maskOpacity,sizeof(l->maskOpacity));
            readExact(l->color,sizeof(l->color));
            readExact(l->wash,sizeof(l->wash));
            readExact(&l->blend,sizeof(l->blend));
            readExact(&l->revealMode,sizeof(l->revealMode));
            readExact(l->reveal,sizeof(l->reveal));
            if (streaming) {
                readExact(&specs[i].pad, sizeof(uint32_t));
                CHECK(specs[i].pad <= 144, @"invalid blur padding");
                if (specs[i].pad) {
                    readExact(specs[i].radii, sizeof(specs[i].radii));
                    for (int j=0; j<3; j++) CHECK(specs[i].radii[j]<=48, @"invalid blur radius");
                }
            }
            if (sourceSize[i][0]) {
                float focus[2] = {0.5f,0.5f};
                if (fit[i]==FitSubject) {
                    readExact(focus,sizeof(focus));
                    CHECK(isfinite(focus[0]) && isfinite(focus[1]) &&
                          focus[0]>=0 && focus[0]<=1 && focus[1]>=0 && focus[1]<=1, @"invalid subject focus");
                }
                float sx = (float)sourceSize[i][0]/l->w, sy = (float)sourceSize[i][1]/l->h;
                if (fit[i]==FitContain) sx = sy = fmaxf(sx,sy);
                else if (fit[i]==FitNone) sx = sy = 1;
                else if (fit[i]!=FitFill) sx = sy = fminf(sx,sy);
                float left = (sourceSize[i][0]-sx*l->w)*focus[0];
                float top = (sourceSize[i][1]-sy*l->h)*focus[1];
                crops[i][0] = fit[i]==FitNone ? truncf(left) : left;
                crops[i][1] = fit[i]==FitNone ? truncf(top) : top;
                crops[i][2] = sx;
                crops[i][3] = sy;
            }
            CHECK(l->blend <= 8, @"invalid blend mode");
            CHECK(l->revealMode <= 8 && isfinite(l->reveal[0]) && isfinite(l->reveal[1]) &&
                  isfinite(l->reveal[2]) && isfinite(l->reveal[3]), @"invalid geometric reveal record");
            if (l->revealMode == 1) CHECK(l->reveal[0] >= 0 && l->reveal[0] <= 100 && l->reveal[1] >= 0 && l->reveal[1] <= 100 &&
                                           l->reveal[2] >= 0 && l->reveal[2] <= 100 && l->reveal[3] >= 0 && l->reveal[3] <= 100,
                                           @"invalid inset reveal record");
            if (l->revealMode >= 2 && l->revealMode <= 5) CHECK(l->reveal[0] >= 0 && l->reveal[0] <= 1 &&
                                                                   (l->revealMode < 4 || (l->reveal[1] >= 0 && l->reveal[1] <= 3)),
                                                                   @"invalid shape reveal record");
            if (l->revealMode >= 6) CHECK(l->reveal[0] >= 0 && l->reveal[0] <= 1 && l->reveal[1] >= 0 && l->reveal[1] <= 3 &&
                                             l->reveal[2] >= 1 && l->reveal[2] <= 32 && l->reveal[3] >= 1 && l->reveal[3] <= 32,
                                             @"invalid pattern reveal record");
            uint32_t mask = l->maskMode, mode = mask & 7u;
            uint32_t edge = (mask >> 3u) & 63u, direction = (mask >> 9u) & 3u;
            uint32_t period = ((mask >> 11u) & 255u) + 1u, offset = (mask >> 19u) & 255u;
            CHECK((mask & 0x78000000u) == 0 && mode <= 7 && l->maskOpacity >= 0 && l->maskOpacity <= 1,
                  @"invalid mask record");
            if (mode <= 3) CHECK((mask & 0x7ffffff8u) == 0, @"invalid shape mask parameters");
            if (mode == 4) CHECK(edge <= 49 && direction <= 3 && period == 1 && offset == 0,
                                 @"invalid linear-gradient mask record");
            if (mode == 5) CHECK(edge <= 49 && direction == 0 && period == 1 && offset == 0,
                                 @"invalid radial-gradient mask record");
            if (mode == 6) CHECK(edge == 0 && direction == 0 && period >= 2 && offset < period,
                                 @"invalid scanline mask record");
            if (mode == 7) {
                CHECK((mask & 0xfffffff8u) == 0, @"invalid asset mask parameters");
                uint64_t end = (uint64_t)matteOffsets[i] + (uint64_t)l->w * l->h;
                CHECK(matteOffsets[i] != UINT32_MAX && end <= matteBytes, @"missing or out-of-range retained asset mask");
            }
            CHECK(isfinite(l->color[0]) && l->color[0] >= 0 && l->color[0] <= 1 &&
                  isfinite(l->color[1]) && l->color[1] >= 0 && l->color[1] <= 4 &&
                  isfinite(l->color[2]) && l->color[2] >= 0 && l->color[2] <= 4 &&
                  isfinite(l->color[3]) && l->color[3] >= 0 && l->color[3] <= 4,
                  @"invalid color effect record");
            CHECK(isfinite(l->wash[0]) && l->wash[0] >= 0 && l->wash[0] <= 255 &&
                  isfinite(l->wash[1]) && l->wash[1] >= 0 && l->wash[1] <= 255 &&
                  isfinite(l->wash[2]) && l->wash[2] >= 0 && l->wash[2] <= 255 &&
                  isfinite(l->wash[3]) && l->wash[3] >= 0 && l->wash[3] <= 255 &&
                  isfinite(l->wash[4]) && l->wash[4] >= 0 && l->wash[4] <= 1,
                  @"invalid wash effect record");
            if (changed & (1u << i)) {
                if (l->solid == 2) {
                    uint32_t index;
                    readExact(&index,sizeof(index));
                    videoTextures[l->offset] = [videos[l->offset] textureAtIndex:index];
                    CHECK(videoTextures[l->offset], @"missing video texture");
                    imported++;
                    continue;
                }
                CHECK(!l->solid, @"invalid update to solid layer");
                readExact((char *)data.contents + l->offset*4, l->w*l->h*4);
            }
        }
        CVPixelBufferRef dst = NULL;
        if (encode) {
            for (unsigned wait=0; !input.readyForMoreMediaData; wait++) {
                CHECK(wait<30000 && writer.status==AVAssetWriterStatusWriting, @"encoder stalled: %@",writer.error);
                usleep(1000);
            }
            if (!redraw) {
                CHECK(previous && [adaptor appendPixelBuffer:previous withPresentationTime:CMTimeMake(frame,fps)], @"repeat: %@",writer.error);
                continue;
            }
            if (previous) { CVPixelBufferRelease(previous); previous = NULL; }
            CHECK(!CVPixelBufferPoolCreatePixelBuffer(NULL,adaptor.pixelBufferPool,&dst), @"pool allocation");
        }
        CVPixelBufferRef target = scratch ?: dst;
        IOSurfaceRef surface = CVPixelBufferGetIOSurface(target);
        CHECK(surface, @"expected IOSurface");
        id<MTLTexture> tex = [device newTextureWithDescriptor:desc iosurface:surface plane:0];
        CHECK(tex && tex.iosurface==surface, @"failed to bind shared texture");
        id<MTLCommandBuffer> cb = [queue commandBuffer];
        uint32_t mapping[32][2] = {0};
        unsigned slot = 0;
        size_t blurBytes = 0;
        id<MTLTexture> outputs[8] = {nil};
        // The previous command is complete. Release old sizes before allocating
        // new ones so seeks and animated radii cannot accumulate storage.
        for (unsigned i=0; i<n; i++) {
            const uint32_t pad = specs[i].pad;
            if (!pad || pad != previousSpec[i].pad) {
                filtered[i] = nil;
                scratchBlur[i] = nil;
            }
            if (!pad) continue;
            const size_t pixels = (layers[i].w+2*pad)*(layers[i].h+2*pad);
            blurBytes += pixels * 16;
            CHECK(pixels<=9437184 && blurBytes<=268435456 && slot<8, @"Metal blur scratch limit exceeded");
            mapping[i][0] = ++slot;
            mapping[i][1] = pad;
        }
        if (slot && !seedPipeline) {
            seedPipeline = makePipeline(device,lib,@"blur_seed");
            horizontal = makePipeline(device,lib,@"blur_horizontal");
            vertical = makePipeline(device,lib,@"blur_vertical");
        }
        for (unsigned i=0; i<n; i++) {
            BlurSpec spec = specs[i];
            if (!spec.pad) continue;
            Layer *l = &layers[i];
            BOOL dirty = !filtered[i] || (changed & (1u<<i)) ||
                memcmp(&spec, &previousSpec[i], sizeof(spec)) ||
                memcmp(crops[i], previousCrop[i], sizeof(crops[i])) ||
                memcmp(l->wash, previousWash[i], sizeof(l->wash));
            if (!filtered[i]) {
                MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float
                    width:l->w+2*spec.pad height:l->h+2*spec.pad mipmapped:NO];
                d.storageMode = MTLStorageModePrivate;
                d.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;
                filtered[i] = [device newTextureWithDescriptor:d];
                scratchBlur[i] = [device newTextureWithDescriptor:d];
                CHECK(filtered[i] && scratchBlur[i], @"Metal blur allocation failed");
            }
            outputs[mapping[i][0]-1] = filtered[i];
            if (!dirty) continue;
            previousSpec[i] = spec;
            memcpy(previousCrop[i], crops[i], sizeof(crops[i]));
            memcpy(previousWash[i], l->wash, sizeof(l->wash));
            id<MTLComputeCommandEncoder> seed = [cb computeCommandEncoder];
            [seed setComputePipelineState:seedPipeline];
            [seed setTexture:filtered[i] atIndex:0];
            [seed setTexture:(l->solid==2 ? videoTextures[l->offset] : empty) atIndex:1];
            [seed setBytes:l length:sizeof(*l) atIndex:0];
            [seed setBuffer:data offset:0 atIndex:1];
            [seed setBytes:&spec.pad length:sizeof(spec.pad) atIndex:2];
            [seed setBytes:&turns[i] length:sizeof(turns[i]) atIndex:4];
            [seed setBytes:crops[i] length:sizeof(crops[i]) atIndex:3];
            [seed dispatchThreads:MTLSizeMake(filtered[i].width,filtered[i].height,1) threadsPerThreadgroup:MTLSizeMake(16,16,1)];
            [seed endEncoding];
            for (unsigned j=0; j<3; ++j) {
                if (!spec.radii[j]) continue;
                boxPass(cb,horizontal,filtered[i],scratchBlur[i],spec.radii[j]);
                boxPass(cb,vertical,scratchBlur[i],filtered[i],spec.radii[j]);
            }
        }
        id<MTLComputeCommandEncoder> enc = [cb computeCommandEncoder];
        [enc setComputePipelineState:pipeline];
        [enc setTexture:tex atIndex:0];
        for (unsigned i=0; i<8; ++i) [enc setTexture:videoTextures[i] ?: empty atIndex:i+1];
        for (unsigned i=0; i<8; ++i) [enc setTexture:outputs[i] ?: empty atIndex:i+9];
        [enc setBytes:mapping length:sizeof(mapping) atIndex:4];
        [enc setBytes:layers length:sizeof(Layer)*MAX(1,n) atIndex:0];
        [enc setBuffer:data offset:0 atIndex:1];
        [enc setBytes:&n length:4 atIndex:2];
        [enc setBytes:&header[4] length:4 atIndex:3];
        [enc setBuffer:mattes offset:0 atIndex:5];
        [enc setBytes:matteOffsets length:sizeof(uint32_t)*MAX(1,n) atIndex:6];
        [enc setBytes:turns length:sizeof(turns) atIndex:8];
        [enc setBytes:crops length:sizeof(crops) atIndex:7];
        [enc dispatchThreads:MTLSizeMake(w,h,1) threadsPerThreadgroup:MTLSizeMake(16,16,1)];
        [enc endEncoding];
        [cb commit];
        [cb waitUntilCompleted];
        CHECK(cb.status==MTLCommandBufferStatusCompleted, @"GPU: %@",cb.error);
        gpu += cb.GPUEndTime-cb.GPUStartTime;
        if (rgb) {
            CHECK(!CVPixelBufferLockBaseAddress(target,kCVPixelBufferLock_ReadOnly), @"RGB lock");
            uint8_t *out = packed.mutableBytes;
            const uint8_t *src = CVPixelBufferGetBaseAddress(target);
            size_t stride = CVPixelBufferGetBytesPerRow(target);
            for (size_t y=0; y<h; y++) {
                const uint8_t *row = src+y*stride;
                for (unsigned x=0; x<w; x++) {
                    *out++=row[4*x+2]; *out++=row[4*x+1]; *out++=row[4*x];
                }
            }
            CVPixelBufferUnlockBaseAddress(target,kCVPixelBufferLock_ReadOnly);
            CHECK(fwrite(packed.bytes,1,packed.length,stdout)==packed.length && !fflush(stdout), @"frame write");
        }
        if (raw) {
            CHECK(!CVPixelBufferLockBaseAddress(target,kCVPixelBufferLock_ReadOnly), @"lock");
            for (size_t y=0; y<h; y++)
                CHECK(fwrite((char *)CVPixelBufferGetBaseAddress(target)+y*CVPixelBufferGetBytesPerRow(target),4,w,stdout)==w, @"write");
            CVPixelBufferUnlockBaseAddress(target,kCVPixelBufferLock_ReadOnly);
        }
        if (encode) {
            if (copy) copyFrame(target,dst,w,h);
            else CHECK(tex.iosurface==CVPixelBufferGetIOSurface(dst), @"surface changed");
            CHECK([adaptor appendPixelBuffer:dst withPresentationTime:CMTimeMake(frame,fps)], @"append: %@",writer.error);
            if (streaming && frame == 0) {
                fputs("kavio-metal:first-frame-accepted\n",stderr);
                fflush(stderr);
            }
            if (streaming) previous = dst; else CVPixelBufferRelease(dst);
        }
    }
    if (previous) CVPixelBufferRelease(previous);
    if (scratch) CVPixelBufferRelease(scratch);
    for (unsigned i=0; i<videoCount; ++i) [videos[i] close];
    if (encode) {
        [writer endSessionAtSourceTime:CMTimeMake(frames,fps)];
        [input markAsFinished];
        dispatch_semaphore_t done=dispatch_semaphore_create(0);
        [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
        CHECK(!dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,60LL*NSEC_PER_SEC)) &&
              writer.status==AVAssetWriterStatusCompleted, @"finish: %@",writer.error);
    }
    if (videoCount) {
        CHECK(imported && fwrite("KZC1",1,4,stdout)==4 && fwrite(&frames,4,1,stdout)==1 &&
              !fflush(stdout), @"device video confirmation failed");
    }
    fprintf(stderr,"{\"frames\":%u,\"gpuMs\":%.3f,\"frameCopies\":%u}\n",frames,gpu*1000,copy?frames:0);
  }
  return 0;
}

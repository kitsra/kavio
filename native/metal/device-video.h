#import <Metal/Metal.h>
#import <CoreVideo/CoreVideo.h>

@interface KavioLoopCacheBudget : NSObject
- (BOOL)retainPixelBuffer:(CVPixelBufferRef)pixel;
- (void)releasePixelBuffer:(CVPixelBufferRef)pixel;
@end

// The returned texture and its backing pixel buffer remain valid until the
// next request. The caller must complete its command buffer before advancing.
@interface KavioDeviceVideo : NSObject
- (instancetype)initWithPath:(NSString *)path fps:(double)fps device:(id<MTLDevice>)device
             loopCacheBudget:(KavioLoopCacheBudget *)loopCacheBudget;
@property(nonatomic, readonly) NSUInteger sourceWidth, sourceHeight, quarterTurns;
- (void)limitCropReorderBytes:(uint64_t)bytes;
- (void)configureForwardLoopFrom:(uint32_t)start to:(uint32_t)end;
- (id<MTLTexture>)textureAtIndex:(uint32_t)index;
- (void)close;
@end

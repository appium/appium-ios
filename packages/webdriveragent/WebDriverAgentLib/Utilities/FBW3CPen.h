#import <UIKit/UIKit.h>

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBW3CGestureItem;

typedef NS_ENUM(NSUInteger, FBPenPhase) {
  FBPenDown,
  FBPenMove,
  FBPenUp,
};

/** One contact in a single Pencil stroke, timed from the beginning of the request. */
@interface FBW3CPenSample : NSObject

@property (nonatomic, readonly) FBPenPhase phase;
@property (nonatomic, readonly) CGPoint point;
@property (nonatomic, readonly) NSTimeInterval offset;

/** Resolve contact samples in tick order. A pause-only source produces no samples. */
+ (nullable NSArray<FBW3CPenSample *> *)samplesForItems:(NSArray<FBW3CGestureItem *> *)items
                                                 error:(NSError *_Nullable *_Nullable)error;

/** Convert a single finger to a stylus using the interface orientation for azimuth. Discard the recording on failure. */
- (BOOL)applyToDigitizerEvent:(CFTypeRef)event orientation:(UIInterfaceOrientation)orientation;

@end

NS_ASSUME_NONNULL_END

#endif

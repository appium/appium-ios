#import <Foundation/Foundation.h>

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBGestureCoordinateContext;
@class XCPointerEventPath;
@class XCSynthesizedEventRecord;

enum { FBMaxStreamFingers = 5 };

/** One press or lift tick with all of its simultaneous screen positions. */
@interface FBTouchStep : NSObject
@property (nonatomic) BOOL lift;
/** Seconds from the start of the record. */
@property (nonatomic) NSTimeInterval offset;
@property (nonatomic) NSMutableArray<NSValue *> *points;
@end

/** Compose stationary touches with Recap and play them through XCTest. */
@interface FBW3CTouchStream : NSObject

/** Return a player for the selected main display, or nil if the runtime lacks stream support. */
+ (nullable instancetype)streamForContext:(FBGestureCoordinateContext *)context;

/**
 Compose ordered press and lift ticks without sending events. Equal offsets
 preserve tick order. Return nil if composition fails.
 */
- (nullable XCSynthesizedEventRecord *)recordForSteps:(NSArray<FBTouchStep *> *)steps;

/**
 Send a prepared record once and wait for XCTest. On failure return NO and
 set `error`. Do not replay the record because some touches may have been delivered.
 */
- (BOOL)dispatchRecord:(XCSynthesizedEventRecord *)stream error:(NSError **)error;

@end

NS_ASSUME_NONNULL_END

#endif

#import <UIKit/UIKit.h>

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBGestureCoordinateContext;
@class FBW3CPenSample;
@class XCPointerEventPath;
@class XCSynthesizedEventRecord;

enum { FBMaxStreamFingers = 5 };

/** One press or lift tick with all of its simultaneous screen positions. */
@interface FBTouchStep : NSObject
@property (nonatomic) BOOL lift;
/** Seconds from the start of the record. */
@property (nonatomic) NSTimeInterval offset;
@property (nonatomic) NSMutableArray<NSValue *> *points;
/** Active contact slots to lift, or nil when the most recent contacts lift first. */
@property (nonatomic, nullable) NSIndexSet *liftIndexes;
@end

/** Compose stationary touches or pen strokes with Recap and play them through XCTest. */
@interface FBW3CTouchStream : NSObject

/** Return a player for the selected main display, or nil if the runtime lacks stream support. */
+ (nullable instancetype)streamForContext:(FBGestureCoordinateContext *)context;

/**
 The first path is the held finger. Remaining paths are taps inside that hold,
 in chronological order. Return nil if no record can be prepared. Sends no events.
 */
- (nullable XCSynthesizedEventRecord *)recordForHold:(NSArray<XCPointerEventPath *> *)paths;

/**
 Compose ordered press and lift ticks without sending events. Equal offsets
 preserve tick order. Return nil if composition or contact ID validation fails.
 */
- (nullable XCSynthesizedEventRecord *)recordForSteps:(NSArray<FBTouchStep *> *)steps;

/** Compose Pencil samples in the given interface orientation. Return nil if any contact cannot be converted. */
- (nullable XCSynthesizedEventRecord *)recordForPenSamples:(NSArray<FBW3CPenSample *> *)samples
                                             orientation:(UIInterfaceOrientation)orientation;

/**
 Send a prepared record once and wait for XCTest. On failure return NO and
 set `error`. Do not replay the record because some touches may have been delivered.
 */
- (BOOL)dispatchRecord:(XCSynthesizedEventRecord *)stream error:(NSError **)error;

@end

NS_ASSUME_NONNULL_END

#endif

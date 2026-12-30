#import <Foundation/Foundation.h>

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBGestureCoordinateContext;
@class XCPointerEventPath;
@class XCSynthesizedEventRecord;

enum { FBMaxStreamFingers = 5 };

// One press or lift tick with all of its simultaneous screen positions.
@interface FBTouchStep : NSObject
@property (nonatomic) BOOL lift;
@property (nonatomic) NSTimeInterval offset;
@property (nonatomic) NSMutableArray<NSValue *> *points;
@property (nonatomic, nullable) NSIndexSet *liftIndexes;
@end

// Private Recap composition and XCTest playback for the selected display.
// A nil player or record allows fallback. Playback must never be retried.
@interface FBW3CTouchStream : NSObject
+ (nullable instancetype)streamForContext:(FBGestureCoordinateContext *)context;
- (nullable XCSynthesizedEventRecord *)recordForHold:(NSArray<XCPointerEventPath *> *)paths;
- (nullable XCSynthesizedEventRecord *)recordForSteps:(NSArray<FBTouchStep *> *)steps;
- (BOOL)dispatchRecord:(XCSynthesizedEventRecord *)stream error:(NSError **)error;
@end

NS_ASSUME_NONNULL_END

#endif

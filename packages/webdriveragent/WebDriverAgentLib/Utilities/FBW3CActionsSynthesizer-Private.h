/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CActionsSynthesizer.h"
#import "FBW3CActionsParser.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBGestureCoordinateContext;

@interface FBKeyActionStep : NSObject

/*! The record to perform. A delay is performed instead if the record is nil */
@property (nullable, nonatomic) XCSynthesizedEventRecord *record;
/*! The delay in seconds */
@property (nonatomic) NSTimeInterval delay;
@property (nonatomic) BOOL beginsPersistentState;
@property (nonatomic) BOOL endsPersistentState;

@end

@class FBW3CTouchStream;

/** Playback stays synchronous so the next element can be resolved after the previous lift. */
@protocol FBW3CTapPlayback <NSObject>
/** Monotonic seconds on the same clock used for playback deadlines. */
@property (nonatomic, readonly) NSTimeInterval currentTime;

/** Wait only for the remaining time. Return YES if the clock had to advance. */
- (BOOL)waitUntil:(NSTimeInterval)deadline;

/** Dispatch the prepared stream if available, otherwise use the original paths. */
- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record
                     stream:(nullable XCSynthesizedEventRecord *)stream
                     player:(nullable FBW3CTouchStream *)player
                      error:(NSError *_Nullable *_Nullable)error;
@end

@interface FBW3CActionsSynthesizer ()

/** Yield records in order, resolving each group against the current UI. */
- (BOOL)enumerateTapRecordsWithPlayback:(id<FBW3CTapPlayback>)playback error:(NSError *_Nullable *_Nullable)error;

/** Select a player only for touch groups eligible for a stream. */
- (nullable FBW3CTouchStream *)playerForTouchRecord;

/** Compose a stream without committing to playback. */
- (nullable XCSynthesizedEventRecord *)recordForStream:(FBW3CTouchStream *)player;

@property (nonatomic) NSTimeInterval hoverDelay;

/** A lone mouse move uses a bounded confirmation interval. */
- (BOOL)isStandaloneHover:(NSArray<XCPointerEventPath *> *)paths;

/** Rebuild the hover if orientation changed during the initial delay. */
- (nullable XCSynthesizedEventRecord *)hoverRecordAfterDelay:(XCSynthesizedEventRecord *)record
                                                       error:(NSError *_Nullable *_Nullable)error;

@property (nonatomic, nullable) FBW3CTouchStream *penStream;

/** Prepare a continuous stream only while the validated orientation still applies. */
- (nullable FBW3CTouchStream *)playerForContinuousTaps;
- (nullable XCSynthesizedEventRecord *)continuousRecordForPlayer:(FBW3CTouchStream *)player;


@property (nonatomic, nullable) FBW3CActionTimeline *timeline;

/** Parse once for both routing and synthesis. */
- (nullable FBW3CActionTimeline *)timelineWithError:(NSError *_Nullable *_Nullable)error;

/** Create a record targeting the validated display and current application orientation. */
- (nullable XCSynthesizedEventRecord *)eventRecordForContext:(FBGestureCoordinateContext *)coordinateContext
                                                      error:(NSError *_Nullable *_Nullable)error;

@end

@interface FBW3CActionsSynthesizer (KeyboardPaths)

/** Build ordinary text paths at their shared tick offsets. */
- (nullable NSArray<XCPointerEventPath *> *)eventPathsForKeyboard:(FBW3CInputSource *)source
                                                           error:(NSError *_Nullable *_Nullable)error;

/** Prepare the full keyboard plan before sending its first record. */
- (nullable NSArray<FBKeyActionStep *> *)keyActionStepsWithError:(NSError *_Nullable *_Nullable)error;

/** Build the best-effort modifier release used after a dispatch error. */
- (nullable XCSynthesizedEventRecord *)modifierReleaseRecord;
@end

NS_ASSUME_NONNULL_END

#endif

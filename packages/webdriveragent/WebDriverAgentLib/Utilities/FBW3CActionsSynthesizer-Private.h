/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CActionsSynthesizer.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBGestureCoordinateContext;

// Limit waits outside XCTest for both keyboard and touch input.
#define MAX_ACTIONS_PAUSES_MS 300000

@interface FBW3CActionsSynthesizer ()

/** Tick starts and the end of the last tick in ms. Absent for standalone keyboard planning. */
@property (nonatomic, copy, nullable) NSArray<NSNumber *> *tickOffsets;

/** Preserve tick indices while handling cancellations and resolving element references. */
- (NSArray<NSDictionary<NSString *, id> *> *)preprocessedActionItemsWith:(NSArray<NSDictionary<NSString *, id> *> *)actionItems;

/** Return the only active keyboard source with shared delays folded in, or nil for mixed input. */
- (nullable NSDictionary<NSString *, id> *)singleKeyAction;

/** Create a record targeting the validated display and current application orientation. */
- (nullable XCSynthesizedEventRecord *)eventRecordForContext:(FBGestureCoordinateContext *)coordinateContext
                                                      error:(NSError *_Nullable *_Nullable)error;
@end

@interface FBW3CActionsSynthesizer (KeyboardPaths)

/** Build ordinary keyboard paths for a record that may also contain touches. */
- (nullable NSArray<XCPointerEventPath *> *)eventPathsWithKeyAction:(NSDictionary<NSString *, id> *)actionDescription
                                                       forActionId:(NSString *)actionId
                                                             error:(NSError *_Nullable *_Nullable)error;
@end

NS_ASSUME_NONNULL_END

#endif

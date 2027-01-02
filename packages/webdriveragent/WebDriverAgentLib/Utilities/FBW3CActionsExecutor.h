/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <Foundation/Foundation.h>

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBW3CActionsSynthesizer;
@class XCSynthesizedEventRecord;

/** Dispatch a request and own its waits and failure cleanup. */
@interface FBW3CActionsExecutor : NSObject

/** Use a request-scoped transformer, including for any deferred coordinates. */
- (instancetype)initWithSynthesizer:(FBW3CActionsSynthesizer *)synthesizer;

/** Prepare and play the request once. Stop at the first failed record. */
- (BOOL)executeWithError:(NSError *_Nullable *_Nullable)error;

/**
 Send the groups prepared by `synthesizeWithError:` when `hasRepeatedTaps` is true.
 Resolve later element targets at their move ticks and honor trailing waits.
 Return NO and set `error` on the first failure. Earlier groups may already have run.
 */
- (BOOL)performRepeatedTapsWithError:(NSError **)error;

/**
 Send the record returned by `synthesizeWithError:` when `hasRepeatedTaps` is false.
 Eligible finger gestures fall back to XCTest paths if Recap preparation fails.
 Pen gestures require a prepared stylus stream. Return NO and set `error` on
 a playback failure without retrying.
 */
- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record error:(NSError **)error;

@end

NS_ASSUME_NONNULL_END

#endif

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

@end

NS_ASSUME_NONNULL_END

#endif

/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <Foundation/Foundation.h>

@class FBAlert;

NS_ASSUME_NONNULL_BEGIN

/** A session's validated automatic alert filter. */
@interface FBAlertFilter : NSObject

@property (nonatomic, copy, readonly) NSString *format;

/** An empty string disables filtering. Invalid input returns nil with a validation message. */
+ (nullable instancetype)filterWithFormat:(id)format error:(NSString * _Nullable * _Nullable)error;

/** Called on the monitor's main queue. A failed comparison leaves automatic handling enabled. */
- (BOOL)shouldIgnoreAlert:(FBAlert *)alert;

@end

NS_ASSUME_NONNULL_END

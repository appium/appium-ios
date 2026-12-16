/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlert.h"
#import "FBSettingsHandler.h"
#import "NSPredicate+FBFormat.h"

NS_ASSUME_NONNULL_BEGIN

@interface NSPredicate (FBAlertFilter)

/** Compiles a validated direct snapshot comparison. An empty filter returns nil. */
+ (nullable NSPredicate *)fb_alertPredicateWithFormat:(NSString *)format;

@end

@interface FBSettingsHandler (FBAlertFilter)

/** Returns a validation message on failure, or nil after applying the filter. */
+ (nullable NSString *)configureAutoAlertIgnorePredicate:(nullable id)value;

@end

@interface FBAlert (FBAlertFilter)

/** Native alert or sheet type from detection. Safari uses an inner snapshot instead. */
- (nullable NSString *)fb_nativeAlertType;

@end

NS_ASSUME_NONNULL_END

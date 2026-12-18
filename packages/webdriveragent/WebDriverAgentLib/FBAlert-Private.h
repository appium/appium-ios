/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlert.h"

NS_ASSUME_NONNULL_BEGIN

@interface FBAlert (FBAlertFilter)

/** The monitor controls lookup order and checks each application separately. */
+ (instancetype)alertScopedToApplication:(XCUIApplication *)application;

/** Safari dialogs use an inner snapshot and have no native alert type. */
- (nullable NSString *)fb_nativeAlertType;

/** Evaluates the formatted predicate against the detected alert's cached snapshot. */
- (BOOL)matchesPredicate:(NSPredicate *)predicate;

@end

NS_ASSUME_NONNULL_END

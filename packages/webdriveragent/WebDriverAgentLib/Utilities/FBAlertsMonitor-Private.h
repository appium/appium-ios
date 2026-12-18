/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlertsMonitor.h"

#import "FBAlert.h"

@class FBAlertFilter;

NS_ASSUME_NONNULL_BEGIN

@interface FBAlertsMonitor ()

@property (nonatomic, copy, nullable) FBAlertFilter * _Nullable (^filterProvider)(void);

- (void)pollSystemApplication:(XCUIApplication *)systemApp
           activeApplications:(NSArray<XCUIApplication *> *)apps
     limitedAccessApplication:(XCUIApplication * _Nullable (^)(void))fallback;

- (void)pollAlerts:(NSArray<FBAlert *> *)alerts limitedAccessAlert:(FBAlert * _Nullable (^)(void))fallback;

@end

NS_ASSUME_NONNULL_END

/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlert.h"

NS_ASSUME_NONNULL_BEGIN

typedef void (^FBAlertCandidateHandler)(FBAlert *alert, BOOL *stop);
typedef XCUIApplication * _Nullable (^FBAlertApplicationProvider)(void);

@interface FBAlert ()

/**
 Enumerates detected candidate alerts in priority order: SpringBoard first,
 then each deduplicated application in applications, then the iOS 18+
 limited-access prompt application (resolved lazily only if earlier candidates
 do not stop enumeration).
 */
+ (void)enumerateCandidateAlertsForApplications:(NSArray<XCUIApplication *> *)applications
                                     usingBlock:(FBAlertCandidateHandler)block;

/**
 Enumerates detected candidate alerts using the supplied system application and
 lazy limited-access prompt provider.
 */
+ (void)enumerateCandidateAlertsWithSystemApplication:(nullable XCUIApplication *)systemApp
                                         applications:(NSArray<XCUIApplication *> *)applications
                             limitedAccessApplication:(nullable FBAlertApplicationProvider)limitedAccessApplication
                                           usingBlock:(FBAlertCandidateHandler)block;

/** Safari dialogs use an inner snapshot and have no native alert type. */
- (nullable NSString *)fb_nativeAlertType;

/** Evaluates the formatted predicate against the detected alert's cached snapshot. */
- (BOOL)matchesPredicate:(NSPredicate *)predicate;

@end

NS_ASSUME_NONNULL_END

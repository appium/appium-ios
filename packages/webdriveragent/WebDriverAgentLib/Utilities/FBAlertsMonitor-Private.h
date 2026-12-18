/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlertsMonitor.h"

#import "FBAlert-Private.h"

@class FBAlertFilter;

NS_ASSUME_NONNULL_BEGIN

typedef void (^FBAlertCandidateEnumerator)(FBAlertCandidateHandler handler);

@interface FBAlertsMonitor ()

@property (nonatomic, copy, nullable) FBAlertFilter * _Nullable (^filterProvider)(void);

- (void)pollCandidateAlertsUsingEnumerator:(FBAlertCandidateEnumerator)enumerate;

@end

NS_ASSUME_NONNULL_END

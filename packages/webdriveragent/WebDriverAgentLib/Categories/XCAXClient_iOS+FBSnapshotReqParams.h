/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "XCAXClient_iOS.h"

NS_ASSUME_NONNULL_BEGIN

/// XCTest snapshot parameter that honors accessibility modal views within each window.
extern NSString *const FBSnapshotHonorModalViewsKey;
extern NSString *const FBSnapshotMaxChildrenKey;
extern NSString *const FBSnapshotMaxDepthKey;

/// Pass nil to remove the override and restore XCTest’s default for this parameter.
void FBSetCustomParameterForElementSnapshot (NSString* name, id _Nullable value);

id __nullable FBGetCustomParameterForElementSnapshot (NSString *name);

@interface XCAXClient_iOS (FBSnapshotReqParams)

@end

NS_ASSUME_NONNULL_END

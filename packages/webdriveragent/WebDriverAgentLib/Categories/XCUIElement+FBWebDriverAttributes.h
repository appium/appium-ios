/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <WebDriverAgentLib/FBElement.h>
#import <WebDriverAgentLib/XCUIElement.h>
#import <WebDriverAgentLib/FBXCElementSnapshotWrapper.h>

NS_ASSUME_NONNULL_BEGIN

@interface XCUIElement (WebDriverAttributes) <FBElement>

/** Read validated attribute names together, preserving aliases and representing nil as NSNull. */
- (NSDictionary<NSString *, id> *)fb_valuesForWDAttributeNames:(NSArray<NSString *> *)names;

@end


@interface FBXCElementSnapshotWrapper (WebDriverAttributes) <FBElement>

/**
 Fetches wdName attribute value for the given snapshot instance

 @param snapshot snapshot instance
 @return wdName attribute value or nil
 */
+ (nullable NSString *)wdNameWithSnapshot:(id<FBXCElementSnapshot>)snapshot;

@end

NS_ASSUME_NONNULL_END

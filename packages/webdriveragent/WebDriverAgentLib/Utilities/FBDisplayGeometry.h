/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>
#import "FBDisplaySnapshotMap.h"

NS_ASSUME_NONNULL_BEGIN

/** Resolve a single element for a WebDriver frame or rect request. */
id<FBXCElementSnapshot> FBSnapshotForDisplayGeometry(XCUIElement *element, BOOL useCustomSnapshot);

/** Geometry counterparts for one source traversal, keyed by original snapshot identity. */
FBDisplaySnapshotMap *_Nullable FBDisplaySnapshotsForTree(id<FBXCElementSnapshot> root, BOOL includeVisibility);

/** Source children on hinged SpringBoard: omit only windows known to belong to another display.
 * Preserve the original tree when the selected display has no known window.
 */
NSArray<id<FBXCElementSnapshot>> *_Nullable FBSourceChildrenForDisplay(id<FBXCElementSnapshot> snapshot);

/** On hinged devices read SpringBoard visibility without dismissing its overlays. */
NSNumber *_Nullable FBSpringBoardDisplayVisibility(id<FBXCElementSnapshot> snapshot);

/** Return the resolved frame, falling back to the snapshot's own frame. */
CGRect FBFrameForDisplayGeometry(id<FBXCElementSnapshot> snapshot);

NS_ASSUME_NONNULL_END

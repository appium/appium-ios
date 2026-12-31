/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBBaseActionsSynthesizer.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

NS_ASSUME_NONNULL_BEGIN

@class FBGestureCoordinateContext;

static NSString *const FB_ACTION_ITEM_TYPE_POINTER_MOVE = @"pointerMove";
static NSString *const FB_ACTION_ITEM_TYPE_POINTER_DOWN = @"pointerDown";
static NSString *const FB_ACTION_ITEM_TYPE_POINTER_UP = @"pointerUp";
static NSString *const FB_ACTION_ITEM_KEY_ORIGIN = @"origin";
static NSString *const FB_ORIGIN_TYPE_VIEWPORT = @"viewport";
static NSString *const FB_ORIGIN_TYPE_POINTER = @"pointer";
static NSString *const FB_ACTION_ITEM_KEY_X = @"x";
static NSString *const FB_ACTION_ITEM_KEY_Y = @"y";

/** A pointer action with a position and contact state inherited from the previous tick. */
@interface FBW3CGestureItem : FBBaseGestureItem

@property (nullable, readonly, nonatomic) FBW3CGestureItem *previousItem;
@property (readonly, nonatomic) CGPoint screenPoint;
@property (readonly, nonatomic) BOOL pointerLifted;
@property (readonly, nonatomic) BOOL pointerPressed;
@property (nonatomic) FBGestureCoordinateContext *coordinateContext;

/** Resolve the action at the given tick offset in milliseconds. Return nil on a positioning error. */
- (nullable instancetype)initWithActionItem:(NSDictionary<NSString *, id> *)actionItem
                                application:(XCUIApplication *)application
                               previousItem:(nullable FBW3CGestureItem *)previousItem
                          coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                     offset:(double)offset
                                      error:(NSError *_Nullable *_Nullable)error;

/** Resolve the current target. A pause before the first move can have no position and no error. */
- (nullable XCUICoordinate *)positionWithError:(NSError **)error;

@end

@interface FBPointerDownItem : FBW3CGestureItem
/** Resolved viewport point for the initial validation path only. */
@property (nonatomic, nullable) NSValue *validationPoint;
@property (nullable, readonly, nonatomic) NSNumber *pressure;
/** Whether the pressure changes the active contact instead of starting a regular touch. */
@property (readonly, nonatomic) BOOL isForcePress;
@end

@interface FBPointerMoveItem : FBW3CGestureItem
/** Duration of the shared tick in milliseconds, including waits from other sources. */
@property (nonatomic) double tickDuration;
@end

@interface FBPointerUpItem : FBW3CGestureItem
@end

@interface FBPointerPauseItem : FBW3CGestureItem
@end

@interface FBW3CGestureItemsChain : FBBaseActionItemsChain
/** Build a single XCTest mouse path, or no paths for a pause-only source. */
- (nullable NSArray<XCPointerEventPath *> *)asMouseEventPathsWithError:(NSError **)error;
@end

NS_ASSUME_NONNULL_END

#endif

/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CActionsSynthesizer-Private.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import "FBErrorBuilder.h"
#import "FBElementCache.h"
#import "FBMacros.h"
#import "FBProtocolHelpers.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CActionsHelpers.h"
#import "FBW3CPointerItems.h"
#import "FBXCodeCompatibility.h"
#import "XCUIElement.h"
#import "XCSynthesizedEventRecord.h"
#import "XCPointerEventPath.h"
#import "XCPointerEvent.h"
#import "XCUIScreen.h"

@implementation FBW3CActionsSynthesizer

- (nullable FBW3CActionTimeline *)timelineWithError:(NSError **)error
{
  if (!_timeline) {
    _timeline = [FBW3CActionTimeline parseActions:self.actions error:error];
  }
  return _timeline;
}

- (NSDictionary *)itemByResolvingOrigin:(NSDictionary *)actionItem
{
  if (!self.elementCache) {
    return actionItem;
  }
  id origin = [actionItem objectForKey:FB_ACTION_ITEM_KEY_ORIGIN];
  if (nil == origin || [@[FB_ORIGIN_TYPE_POINTER, FB_ORIGIN_TYPE_VIEWPORT] containsObject:origin]) {
    return actionItem;
  }
  // Selenium Python client passes 'origin' element in the following format:
  //
  // if isinstance(origin, WebElement):
  //    action["origin"] = {"element-6066-11e4-a52e-4f735466cecf": origin.id}
  if ([origin isKindOfClass:NSDictionary.class]) {
    id element = FBExtractElement(origin);
    if (nil != element) {
      origin = element;
    }
  }

  XCUIElement *instance;
  if ([origin isKindOfClass:XCUIElement.class]) {
    instance = origin;
  } else if ([origin isKindOfClass:NSString.class]) {
    instance = [self.elementCache elementForUUID:(NSString *)origin checkStaleness:YES];
  } else {
    return actionItem;
  }
  NSMutableDictionary<NSString *, id> *processedItem = actionItem.mutableCopy;
  [processedItem setObject:instance forKey:FB_ACTION_ITEM_KEY_ORIGIN];
  return processedItem.copy;
}

static Class FBPointerItemClass(FBW3CActionKind kind)
{
  switch (kind) {
    case FBW3CPointerDown: return FBPointerDownItem.class;
    case FBW3CPointerMove: return FBPointerMoveItem.class;
    case FBW3CPointerUp: return FBPointerUpItem.class;
    case FBW3CPause: return FBPointerPauseItem.class;
    case FBW3CKeyDown:
    case FBW3CKeyUp:
    default:
      return Nil; // Keyboard tokens are handled separately.
  }
}

- (nullable FBW3CGestureItem *)gestureItemForAction:(FBW3CAction *)action
                                          previous:(nullable FBW3CGestureItem *)previous
                                 coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                             error:(NSError **)error
{
  Class gestureItemClass = FBPointerItemClass(action.kind);
  NSDictionary *actionItem = [self itemByResolvingOrigin:action.actionItem];
  double start = action.offset;
  FBW3CGestureItem *gestureItem = [[gestureItemClass alloc] initWithActionItem:actionItem
                                                                 application:self.application
                                                                previousItem:previous
                                                           coordinateContext:coordinateContext
                                                                      offset:start
                                                                       error:error];
  if (nil == gestureItem) {
    return nil;
  }

  if ([gestureItem isKindOfClass:FBPointerMoveItem.class]) {
    FBPointerMoveItem *move = (FBPointerMoveItem *)gestureItem;
    move.tickDuration = action.tickDuration;
    move.duration = action.duration;
  }
  return gestureItem;
}

- (nullable NSArray<XCPointerEventPath *> *)eventPathsForPointer:(FBW3CInputSource *)source
                                                   coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                                               error:(NSError **)error
{
  FBBaseActionItemsChain *chain = [FBBaseActionItemsChain new];
  for (FBW3CAction *action in source.items) {
    FBW3CGestureItem *item = [self gestureItemForAction:action
                                              previous:chain.items.lastObject
                                     coordinateContext:coordinateContext
                                                 error:error];
    if (!item) {
      return nil;
    }
    [chain.items addObject:item];
  }

  return [chain asEventPathsWithError:error];
}

#pragma mark - Record preparation

static BOOL FBRequiresDisplay(NSArray<FBW3CInputSource *> *sources)
{
  for (FBW3CInputSource *source in sources) {
    if (!source.isIdle && source.kind != FBW3CSourceKey) {
      return YES;
    }
  }
  return NO;
}

- (nullable XCSynthesizedEventRecord *)eventRecordForContext:(FBGestureCoordinateContext *)coordinateContext
                                                       error:(NSError **)error
{
  XCUIScreen *screen = coordinateContext.screen;
  if (coordinateContext.usesWindowCoordinates
      && [XCSynthesizedEventRecord instancesRespondToSelector:@selector(initWithName:displayID:interfaceOrientation:)]) {
    return [[XCSynthesizedEventRecord alloc] initWithName:@"W3C Touch Action"
                                               displayID:(unsigned long long)screen.displayID
                                    interfaceOrientation:self.application.interfaceOrientation];
  }
  if (screen.displayID != XCUIScreen.mainScreen.displayID) {
    if (error) {
      *error = [[FBErrorBuilder.builder
                 withDescription:@"Actions on a display other than the main one are not supported by this XCTest version"] build];
    }
    return nil;
  }
  return [self mainScreenEventRecord];
}

- (XCSynthesizedEventRecord *)mainScreenEventRecord
{
  return [[XCSynthesizedEventRecord alloc] initWithName:@"W3C Touch Action"
                                 interfaceOrientation:self.application.interfaceOrientation];
}

- (nullable XCSynthesizedEventRecord *)synthesizeWithError:(NSError **)error
{
  FBW3CActionTimeline *timeline = [self timelineWithError:error];
  if (!timeline) {
    return nil;
  }
  NSArray<FBW3CInputSource *> *actions = timeline.sources;
  NSArray<NSNumber *> *offsets = timeline.tickOffsets;
  _trailingPause = 0;
  // A fresh context owns routing and anchors for every pointer source in this command.
  FBGestureCoordinateContext *coordinateContext = [FBGestureCoordinateContext
    contextWithDisplayRequired:FBRequiresDisplay(actions) error:error];
  if (nil == coordinateContext) {
    return nil;
  }
  XCSynthesizedEventRecord *eventRecord = [self eventRecordForContext:coordinateContext error:error];
  if (nil == eventRecord) {
    return nil;
  }
  NSTimeInterval lastEvent = 0;
  BOOL hasText = NO;
  BOOL hasPointer = NO;
  NSMutableArray<XCPointerEventPath *> *paths = [NSMutableArray array];
  for (FBW3CInputSource *source in actions) {
    if (source.kind == FBW3CSourceNone) {
      continue;
    }
    NSArray<XCPointerEventPath *> *eventPaths = source.kind == FBW3CSourceKey
      ? [self eventPathsForKeyboard:source error:error]
      : [self eventPathsForPointer:source coordinateContext:coordinateContext error:error];
    if (nil == eventPaths) {
      return nil;
    }
    // Text paths include XCTest's typing time in maximumOffset. The final
    // key release, like a finger lift, starts the trailing pause.
    if (source.kind == FBW3CSourceKey) {
      hasText |= eventPaths.count > 0;
      XCPointerEvent *release = eventPaths.lastObject.pointerEvents.firstObject;
      lastEvent = MAX(lastEvent, release.offset);
    } else {
      hasPointer |= eventPaths.count > 0;
      for (XCPointerEventPath *path in eventPaths) {
        lastEvent = MAX(lastEvent, path.maximumOffset);
      }
    }
    // XCTest can report success after delivering only one input. A source
    // that only contributes pauses has no paths and remains a valid clock.
    if (hasText && hasPointer) {
      FBInvalidActionArgument(@"Send keyboard input and pointer gestures in separate requests", error);
      return nil;
    }
    [paths addObjectsFromArray:eventPaths];
  }
  for (XCPointerEventPath *path in paths) {
    [eventRecord addPointerEventPath:path];
  }
  // Compare whole milliseconds so rounding XCTest offsets cannot reject a wait at the limit.
  double trailingMs = offsets.lastObject.doubleValue - round(lastEvent * 1000.0);
  if (trailingMs > MAX_ACTIONS_PAUSES_MS) {
    FBInvalidActionArgument([NSString stringWithFormat:@"Trailing pauses must not exceed %@ seconds",
                             @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
    return nil;
  }
  _trailingPause = FBMillisToSeconds(MAX(0, trailingMs));
  return eventRecord;
}

@end
#endif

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
#import "FBLogger.h"
#import "FBW3CPen.h"
#import "FBW3CTouchStream.h"
#import "FBMacros.h"
#import "FBProtocolHelpers.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CActionsHelpers.h"
#import "FBW3CPointerItems.h"
#import "FBXCodeCompatibility.h"
#import "FBXCTestDaemonsProxy.h"
#import "XCUIElement.h"
#import "XCUIElement+FBUtilities.h"
#import "XCSynthesizedEventRecord.h"
#import "XCPointerEventPath.h"
#import "XCPointerEvent.h"
#import "XCUIScreen.h"

static NSString *const FB_ACTION_TYPE_POINTER = @"pointer";
static NSString *const FB_ACTION_TYPE_KEY = @"key";
static NSString *const FB_ACTION_TYPE_NONE = @"none";

static NSString *const FB_PARAMETERS_KEY_POINTER_TYPE = @"pointerType";
static NSString *const FB_POINTER_TYPE_PEN = @"pen";
static NSString *const FB_POINTER_TYPE_MOUSE = @"mouse";
static NSString *const FB_POINTER_TYPE_TOUCH = @"touch";
static NSString *const FB_KEY_PARAMETERS = @"parameters";
static NSString *const FB_ACTION_ITEM_TYPE_POINTER_CANCEL = @"pointerCancel";

#pragma mark - Stationary contacts

// Validation has already checked the coordinate pair. A relative move
// without offsets leaves both axes unchanged.
static CGPoint FBMoveOffset(NSDictionary *move)
{
  return CGPointMake([move[FB_ACTION_ITEM_KEY_X] doubleValue], [move[FB_ACTION_ITEM_KEY_Y] doubleValue]);
}

// An element hit point is already in portrait screen coordinates. Convert
// only the relative vector from interface axes, leaving the resolved anchor fixed.
static CGPoint FBScreenDelta(CGPoint delta, UIInterfaceOrientation orientation)
{
  switch (orientation) {
    case UIInterfaceOrientationLandscapeLeft:
      return CGPointMake(delta.y, -delta.x);
    case UIInterfaceOrientationLandscapeRight:
      return CGPointMake(-delta.y, delta.x);
    case UIInterfaceOrientationPortraitUpsideDown:
      return CGPointMake(-delta.x, -delta.y);
    case UIInterfaceOrientationUnknown:
    case UIInterfaceOrientationPortrait:
    default:
      return delta;
  }
}

// A viewport position is in WebDriver points. XCTest screen points can be
// in portrait coordinates even when the application is in landscape.
@interface FBW3CTapPosition : NSObject
@property (nonatomic) CGPoint point;
@property (nonatomic, nullable) FBPointerMoveItem *viewportOrigin;
@property (nonatomic, nullable) NSValue *screenPoint;
@property (nonatomic) UIInterfaceOrientation orientation;
- (BOOL)needsLookupForOrientation:(UIInterfaceOrientation)orientation;
- (nullable NSValue *)screenPointForOrientation:(UIInterfaceOrientation)orientation error:(NSError **)error;
@end

@implementation FBW3CTapPosition

- (BOOL)needsLookupForOrientation:(UIInterfaceOrientation)orientation
{
  return nil != self.viewportOrigin && (nil == self.screenPoint || self.orientation != orientation);
}

- (nullable NSValue *)screenPointForOrientation:(UIInterfaceOrientation)orientation error:(NSError **)error
{
  if (!self.viewportOrigin) {
    return [NSValue valueWithCGPoint:self.point];
  }
  if (![self needsLookupForOrientation:orientation]) {
    return self.screenPoint;
  }
  XCUICoordinate *coordinate = [self.viewportOrigin hitpointWithElement:nil
                                                        positionOffset:[NSValue valueWithCGPoint:self.point]
                                                                 error:error];
  if (nil == coordinate) {
    return nil;
  }
  self.screenPoint = [NSValue valueWithCGPoint:coordinate.screenPoint];
  self.orientation = orientation;
  return self.screenPoint;
}

@end

// A completed contact with no movement while pressed. Keep tick indices
// because separate taps can have identical millisecond offsets.
@interface FBW3CTap : NSObject
@property (nonatomic, copy) NSString *source;
@property (nonatomic) NSUInteger down;
@property (nonatomic) NSUInteger up;
@property (nonatomic, copy) NSArray<FBPointerMoveItem *> *moves;
@property (nonatomic) FBW3CTapPosition *position;
@end

@implementation FBW3CTap
@end

// Omitted origin has the same meaning as an explicit viewport move.
// No move at all instead reuses the previous pointer position.
static BOOL FBIsViewportMove(FBPointerMoveItem *move)
{
  id origin = move.actionItem[FB_ACTION_ITEM_KEY_ORIGIN];
  return move && (!origin || [origin isEqual:FB_ORIGIN_TYPE_VIEWPORT]);
}

// XCTest can snapshot the window on every screenPoint read. Resolve each
// absolute point once per source during validation. Playback resolves it
// independently, including after an orientation change.
static void FBResolveValidationPoints(NSArray<FBW3CGestureItem *> *items,
                                      NSArray<FBW3CTap *> *taps, NSUInteger first)
{
  NSMutableDictionary<NSValue *, NSValue *> *points = [NSMutableDictionary dictionary];
  for (NSUInteger i = first; i < taps.count; i++) {
    FBW3CTap *press = taps[i];
    NSDictionary *move = press.moves.lastObject.actionItem;
    if (!FBIsViewportMove(press.moves.lastObject)) {
      continue;
    }
    NSValue *key = [NSValue valueWithCGPoint:FBMoveOffset(move)];
    FBPointerDownItem *down = (FBPointerDownItem *)items[press.down];
    if (!points[key]) {
      points[key] = [NSValue valueWithCGPoint:down.screenPoint];
    }
    down.validationPoint = points[key];
  }
}

// Only split ordinary taps. Keep drags, force presses, implicit touches and
// incomplete sequences on the original XCTest path.
static BOOL FBCollectTaps(NSArray<FBW3CGestureItem *> *items, NSString *source, NSMutableArray<FBW3CTap *> *taps)
{
  NSUInteger first = taps.count;
  FBW3CTap *tap = nil;
  NSMutableArray<FBPointerMoveItem *> *moves = [NSMutableArray array];
  for (NSUInteger i = 0; i < items.count; i++) {
    FBW3CGestureItem *item = items[i];
    if ([item isKindOfClass:FBPointerMoveItem.class]) {
      if (nil != tap) {
        return NO;
      }
      [moves addObject:(FBPointerMoveItem *)item];
    } else if ([item isKindOfClass:FBPointerDownItem.class]) {
      if (nil != tap || ((FBPointerDownItem *)item).isForcePress) {
        return NO;
      }
      tap = [FBW3CTap new];
      tap.source = source;
      tap.down = i;
      tap.moves = moves;
      [moves removeAllObjects];
    } else if ([item isKindOfClass:FBPointerUpItem.class]) {
      if (nil == tap) {
        return NO;
      }
      tap.up = i;
      [taps addObject:tap];
      tap = nil;
    }
  }
  if (tap || moves.count) {
    return NO;
  }
  if (taps.count - first > 1) {
    FBResolveValidationPoints(items, taps, first);
  }
  return YES;
}

static NSArray<NSArray<FBW3CTap *> *> *FBGroupTaps(NSArray<FBW3CTap *> *taps)
{
  if (taps.count < 2) {
    return taps.count ? @[taps] : @[];
  }
  NSArray<FBW3CTap *> *ordered = [taps sortedArrayWithOptions:NSSortStable usingComparator:^NSComparisonResult(FBW3CTap *a, FBW3CTap *b) {
    return [@(a.down) compare:@(b.down)];
  }];
  NSMutableArray<NSArray<FBW3CTap *> *> *groups = [NSMutableArray array];
  NSMutableArray<FBW3CTap *> *group = nil;
  NSUInteger lastUp = 0;
  for (FBW3CTap *tap in ordered) {
    // Never split between contacts that overlap or share a tick.
    if (nil == group || tap.down > lastUp) {
      group = [NSMutableArray array];
      [groups addObject:group];
    }
    [group addObject:tap];
    lastUp = MAX(lastUp, tap.up);
  }
  return groups;
}

static NSUInteger FBLastLiftInGroup(NSArray<FBW3CTap *> *group)
{
  NSUInteger lastUp = 0;
  for (FBW3CTap *tap in group) {
    lastUp = MAX(lastUp, tap.up);
  }
  return lastUp;
}

// Only time with no fingers down is spent outside XCTest. Include leading
// and trailing waits and count overlapping contacts just once.
static double FBIdleTimeBetweenTapRecords(NSArray<NSArray<FBW3CTap *> *> *groups, NSArray<NSNumber *> *offsets)
{
  double idleMs = 0;
  NSUInteger lastUp = 0;
  for (NSArray<FBW3CTap *> *group in groups) {
    idleMs += offsets[group.firstObject.down].doubleValue - offsets[lastUp].doubleValue;
    lastUp = FBLastLiftInGroup(group);
  }
  return idleMs + (offsets.lastObject.doubleValue - offsets[lastUp].doubleValue);
}

// Return the held path followed by the later presses in time order.
// Both the initial plan and a repeated tap group keep each source's
// presses in order. The held path can be first or last.
static NSArray<XCPointerEventPath *> *FBPathsForPressesDuringHold(NSArray<XCPointerEventPath *> *paths,
                                                                 NSArray<FBW3CTap *> *taps,
                                                                 BOOL *hasInstantTap)
{
  NSUInteger heldIndex = taps.firstObject.down < taps.lastObject.down ? 0 : paths.count - 1;
  NSUInteger first = heldIndex == 0 ? 1 : 0;
  NSUInteger end = heldIndex == 0 ? paths.count : heldIndex;
  XCPointerEventPath *held = paths[heldIndex];
  XCPointerEvent *start = held.pointerEvents.firstObject;
  NSTimeInterval previousUp = start.offset;
  for (NSUInteger i = first; i < end; i++) {
    XCPointerEvent *down = paths[i].pointerEvents.firstObject;
    NSTimeInterval up = paths[i].maximumOffset;
    if (![taps[i].source isEqualToString:taps[first].source]
        || down.offset <= previousUp || up < down.offset || up >= held.maximumOffset) {
      return nil;
    }
    if (up <= down.offset) {
      *hasInstantTap = YES;
    }
    previousUp = up;
  }
  if (heldIndex == 0) {
    return paths;
  }
  NSMutableArray *ordered = paths.mutableCopy;
  [ordered removeLastObject];
  [ordered insertObject:held atIndex:0];
  return ordered;
}

static NSArray<XCPointerEventPath *> *FBOrderedHoldPaths(NSArray<XCPointerEventPath *> *hold)
{
  if (hold.count == 2) {
    return hold;
  }
  NSMutableArray *ordered = hold.mutableCopy;
  [ordered removeObjectAtIndex:0];
  [ordered insertObject:hold[0] atIndex:2];
  return ordered;
}

static const NSUInteger FBMaxTapGroupsPerRecord = 10;
static const NSUInteger FBMaxTapsDuringHold = 10;

// For stationary contacts starting together, XCTest can move a held
// finger into a released finger's slot. On iOS 26 and 27 the stable
// release order is path 2, then 1, then 3 (when present). Keep equal
// lifts in source order. Do not extrapolate to larger groups or drags.
static NSArray<XCPointerEventPath *> *FBPathsForSimultaneousPresses(NSArray<XCPointerEventPath *> *paths)
{
  NSMutableArray<XCPointerEventPath *> *ordered = paths.mutableCopy;
  [ordered sortWithOptions:NSSortStable usingComparator:^NSComparisonResult(XCPointerEventPath *a, XCPointerEventPath *b) {
    return [@(a.maximumOffset) compare:@(b.maximumOffset)];
  }];
  if (ordered[0].maximumOffset < ordered[1].maximumOffset) {
    [ordered exchangeObjectAtIndex:0 withObjectAtIndex:1];
  }
  return ordered;
}

// Keep the original paths for validation, timing and older runtimes.
// Return the chronological paths only for a supported two-finger hold.
static NSArray<XCPointerEventPath *> *FBAddEventPaths(XCSynthesizedEventRecord *record,
                                                       NSArray<XCPointerEventPath *> *paths,
                                                       NSArray<FBW3CTap *> *taps)
{
  NSArray<XCPointerEventPath *> *hold = nil;
  BOOL stationary = paths.count == taps.count && paths.count >= 2;
  if (stationary && paths.count <= 3 && taps[0].down == taps[1].down && taps[0].down == taps.lastObject.down) {
    paths = FBPathsForSimultaneousPresses(paths);
  } else if (stationary && paths.count <= 1 + FBMaxTapsDuringHold) {
    BOOL hasInstantTap = NO;
    hold = FBPathsForPressesDuringHold(paths, taps, &hasInstantTap);
    // With separate paths XCTest keeps the held touch in slot 1 for
    // one later press and slot 3 for several. Do not reorder instant
    // taps on this fallback path, which can send a touch to (0, 0).
    if (hold && !hasInstantTap) {
      paths = FBOrderedHoldPaths(hold);
    }
  }
  for (XCPointerEventPath *path in paths) {
    [record addPointerEventPath:path];
  }
  return hold;
}

// Keep ticks separate even if a pause is zero. Within a tick XCTest
// needs all simultaneous presses (or lifts) in one Recap event.
static const double FBMaxTapGapMs = 1000;
static const double FBMaxTapHoldMs = 2000;
static const double FBMaxTapStreamMs = 5000;
static const NSUInteger FBMaxJoinedHoldContacts = 512;
static const double FBMaxJoinedTimelineMs = 90000;
static const double FBMaxJoinedGapMs = 250;
// Longer presses may need an extra stationary sample before lift.
static const double FBMaxJoinedHoldMs = 250;

// The indexed lift API compacts the active array. The next event reuses
// the vacated digitizer IDs, even for fingers that have never lifted.
// Keep a map from Recap slots to the original IDs until the last lift.
static NSArray<FBTouchStep *> *FBIndexedTouchSteps(NSArray<FBTouchStep *> *steps)
{
  NSMutableArray<NSValue *> *active = [NSMutableArray array];
  BOOL releasing = NO;
  for (FBTouchStep *step in steps) {
    if (!step.lift) {
      // Once a group starts lifting, adding a finger before the last
      // lift could reuse an ID that is still active.
      if (releasing || active.count + step.points.count > FBMaxStreamFingers) {
        return nil;
      }
      [active addObjectsFromArray:step.points];
      if ([NSSet setWithArray:active].count != active.count) {
        return nil;
      }
      continue;
    }
    NSMutableIndexSet *indexes = [NSMutableIndexSet indexSet];
    for (NSValue *point in step.points) {
      NSUInteger index = [active indexOfObject:point];
      if (index == NSNotFound || [indexes containsIndex:index]) {
        return nil;
      }
      [indexes addIndex:index];
    }
    step.liftIndexes = indexes;
    [active removeObjectsAtIndexes:indexes];
    releasing = active.count > 0;
  }
  return active.count == 0 ? steps : nil;
}

static NSArray<FBTouchStep *> *FBTouchSteps(NSArray<XCPointerEventPath *> *paths, NSArray<FBW3CTap *> *taps, double maxDurationMs)
{
  if (paths.count != taps.count || taps.count == 0) {
    return nil;
  }
  NSMutableDictionary<NSNumber *, FBTouchStep *> *steps = [NSMutableDictionary dictionary];
  for (NSUInteger i = 0; i < taps.count; i++) {
    FBW3CTap *tap = taps[i];
    XCPointerEvent *down = paths[i].pointerEvents.firstObject;
    NSValue *point = [NSValue valueWithCGPoint:down.coordinate];
    for (NSNumber *tick in @[@(tap.down), @(tap.up)]) {
      BOOL lift = tick.unsignedIntegerValue == tap.up;
      NSTimeInterval offset = lift ? paths[i].maximumOffset : down.offset;
      FBTouchStep *step = steps[tick];
      if (!step) {
        step = [FBTouchStep new];
        step.points = [NSMutableArray array];
        step.offset = offset;
        step.lift = lift;
        steps[tick] = step;
      } else if (step.lift != lift) {
        // Do not invent an order for a shared press and lift.
        return nil;
      }
      if (step.points.count >= FBMaxStreamFingers) {
        return nil;
      }
      [step.points addObject:point];
    }
  }
  // Validate the timeline once before choosing either release order.
  NSArray<NSNumber *> *ticks = [steps.allKeys sortedArrayUsingSelector:@selector(compare:)];
  NSMutableArray<FBTouchStep *> *result = [NSMutableArray arrayWithCapacity:ticks.count];
  for (NSNumber *tick in ticks) {
    FBTouchStep *step = steps[tick];
    if (step.offset < result.lastObject.offset || step.offset > FBMillisToSeconds(maxDurationMs)) {
      return nil;
    }
    [result addObject:step];
  }
  NSMutableArray<NSValue *> *active = [NSMutableArray array];
  // Recap releases the last registered fingers, even if given other
  // coordinates. Walk backwards from the lifts to register simultaneous
  // presses longest first. Crossings need explicit indexes instead.
  for (FBTouchStep *step in result.reverseObjectEnumerator) {
    if (step.lift) {
      for (NSValue *point in step.points) {
        if (active.count >= FBMaxStreamFingers || [active containsObject:point]) {
          return nil;
        }
        [active addObject:point];
      }
    } else {
      NSUInteger count = step.points.count;
      if (count > active.count) {
        return nil;
      }
      NSRange range = NSMakeRange(active.count - count, count);
      NSArray *points = [active subarrayWithRange:range];
      if (![[NSSet setWithArray:points] isEqualToSet:[NSSet setWithArray:step.points]]) {
        return FBIndexedTouchSteps(result);
      }
      step.points = points.mutableCopy;
      [active removeObjectsInRange:range];
    }
  }
  return active.count == 0 ? result : nil;
}

// Use the same tick planner for an isolated tap, a chord and a group
// split off from a longer sequence. Nested holds have their own composer.
static NSArray<FBTouchStep *> *FBStationaryTouchSteps(NSArray<XCPointerEventPath *> *paths, NSArray<FBW3CTap *> *taps)
{
  if (taps.count > 10) {
    return nil;
  }
  NSMutableSet *sources = [NSMutableSet set];
  for (FBW3CTap *tap in taps) {
    [sources addObject:tap.source];
  }
  // A second finger tapping repeatedly must satisfy the hold planner's
  // strict ordering. Do not reinterpret an unsupported hold as a chord.
  if (sources.count > FBMaxStreamFingers || (sources.count == 2 && taps.count > 2)) {
    return nil;
  }
  return FBTouchSteps(paths, taps, FBMaxTapStreamMs);
}

// A held contact can span multiple taps. Each group then has more than
// two steps, so the synchronized batch planner cannot retime it by pairs.
// Keep original path offsets and only join fixed viewport coordinates.
static NSArray<FBTouchStep *> *FBJoinedHoldSteps(NSArray<XCPointerEventPath *> *paths,
                                               NSArray<FBW3CTap *> *taps,
                                               NSArray<NSArray<FBW3CTap *> *> *groups,
                                               NSArray<NSNumber *> *offsets)
{
  // Bound speculative composition. Larger requests retain separate dispatch.
  if (taps.count > FBMaxJoinedHoldContacts || paths.count != taps.count) {
    return nil;
  }
  double previousLift = 0;
  BOOL hasHold = NO;
  for (NSArray<FBW3CTap *> *group in groups) {
    FBW3CTap *first = group.firstObject;
    double start = offsets[first.down].doubleValue;
    if (start - previousLift > FBMaxJoinedGapMs) {
      return nil;
    }
    for (FBW3CTap *tap in group) {
      double down = offsets[tap.down].doubleValue;
      double up = offsets[tap.up].doubleValue;
      if (up <= down || tap.moves.count != 1
          || !FBIsViewportMove(tap.moves.firstObject)) {
        return nil;
      }
      if (group.count > 1 && up - down > FBMaxJoinedHoldMs) {
        hasHold = YES;
      }
      previousLift = MAX(previousLift, up);
    }
  }
  if (!hasHold) {
    return nil;
  }
  NSArray<FBTouchStep *> *steps = FBTouchSteps(paths, taps, FBMaxJoinedTimelineMs);
  // Indexed releases cannot safely insert stationary samples.
  return steps.lastObject.liftIndexes ? nil : steps;
}

@interface FBW3CActionsSynthesizer ()
@property (nonatomic, nullable) NSArray<FBW3CPenSample *> *penSamples;
@property (nonatomic, nullable) FBW3CTouchStream *penStream;
@property (nonatomic) BOOL hasMousePath;
@property (nonatomic) BOOL hasMouseButton;
@property (nonatomic) NSTimeInterval hoverDelay;
@property (nonatomic, nullable) NSMutableArray<FBW3CTap *> *taps;
@property (nonatomic, copy) NSArray<NSArray<FBW3CTap *> *> *tapGroups;
@property (nonatomic, nullable) NSArray<FBTouchStep *> *joinedHoldSteps;
@property (nonatomic) FBGestureCoordinateContext *tapContext;
@property (nonatomic) UIInterfaceOrientation tapOrientation;
@property (nonatomic, nullable) NSArray<XCPointerEventPath *> *holdPaths;
@property (nonatomic, nullable) NSArray<FBTouchStep *> *touchSteps;
@end

@implementation FBW3CActionsSynthesizer

#pragma mark - Shared tick clock and input sources

// Validate even cancelled input. Walk backwards so adjacent pointerCancel
// actions cancel each other, preserving WDA's existing pairing order.
static NSDictionary *FBValidatedSource(NSDictionary *source, NSError **error)
{
  BOOL isPointer = [source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_POINTER];
  BOOL isNone = [source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_NONE];
  NSArray *items = source[FB_KEY_ACTIONS];
  NSMutableArray *normalized = nil;
  BOOL cancelPrevious = NO;
  for (NSUInteger i = items.count; i > 0; i--) {
    NSDictionary *item = items[i - 1];
    if (![item isKindOfClass:NSDictionary.class]) {
      FBInvalidActionArgument(@"Each action item must be an object", error);
      return nil;
    }
    NSString *type = item[FB_KEY_TYPE];
    BOOL isPause = [type isEqual:FB_ACTION_ITEM_TYPE_PAUSE];
    BOOL isMove = [type isEqual:FB_ACTION_ITEM_TYPE_POINTER_MOVE];
    if (isNone && !isPause) {
      FBInvalidActionArgument(@"A 'none' input source only supports pauses", error);
      return nil;
    }
    if ((isMove || [type isEqual:FB_ACTION_ITEM_TYPE_POINTER_DOWN] || [type isEqual:FB_ACTION_ITEM_TYPE_POINTER_UP])
        && !FBValidatePointerProperties(item, isMove, error)) {
      return nil;
    }
    if ((isMove || isPause) && !FBOptDuration(item, @0, error)) {
      return nil;
    }
    if (cancelPrevious || (isPointer && [type isEqual:FB_ACTION_ITEM_TYPE_POINTER_CANCEL])) {
      // Keep both tick indices, but let only the other sources set their durations.
      normalized = normalized ?: items.mutableCopy;
      normalized[i - 1] = @{FB_KEY_TYPE: FB_ACTION_ITEM_TYPE_PAUSE, @"duration": @0};
      cancelPrevious = !cancelPrevious;
    }
  }
  if (!normalized) {
    return source;
  }
  NSMutableDictionary *result = source.mutableCopy;
  result[FB_KEY_ACTIONS] = normalized;
  return result;
}

// Timing and path construction use the same validated, normalized items.
static NSArray<NSNumber *> *FBTickOffsets(NSArray<NSDictionary *> *sources)
{
  NSMutableArray<NSNumber *> *durations = [NSMutableArray array];
  for (NSDictionary *source in sources) {
    NSArray *items = source[FB_KEY_ACTIONS];
    for (NSUInteger i = 0; i < items.count; i++) {
      NSDictionary *item = items[i];
      NSString *type = item[FB_KEY_TYPE];
      if (durations.count == i) {
        [durations addObject:@0];
      }
      if ([type isEqual:FB_ACTION_ITEM_TYPE_POINTER_MOVE] || [type isEqual:FB_ACTION_ITEM_TYPE_PAUSE]) {
        NSNumber *duration = item[@"duration"];
        if (duration.doubleValue > durations[i].doubleValue) {
          durations[i] = duration;
        }
      }
    }
  }
  double offset = 0;
  for (NSUInteger i = 0; i < durations.count; i++) {
    double duration = durations[i].doubleValue;
    durations[i] = @(offset);
    offset += duration;
  }
  [durations addObject:@(offset)];
  return durations;
}

- (NSArray<NSDictionary<NSString *, id> *> *)itemsByResolvingOriginsIn:(NSArray<NSDictionary<NSString *, id> *> *)actionItems
{
  if (!self.elementCache) {
    return actionItems;
  }
  NSMutableArray<NSDictionary<NSString *, id> *> *result = [NSMutableArray array];
  for (NSDictionary<NSString *, id> *actionItem in actionItems) {
    id origin = [actionItem objectForKey:FB_ACTION_ITEM_KEY_ORIGIN];
    if (nil == origin || [@[FB_ORIGIN_TYPE_POINTER, FB_ORIGIN_TYPE_VIEWPORT] containsObject:origin]) {
      [result addObject:actionItem];
      continue;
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
      [result addObject:actionItem];
      continue;
    }
    NSMutableDictionary<NSString *, id> *processedItem = actionItem.mutableCopy;
    [processedItem setObject:instance forKey:FB_ACTION_ITEM_KEY_ORIGIN];
    [result addObject:processedItem.copy];
  }
  return result;
}

static NSString *FBPointerType(NSDictionary *source, NSError **error)
{
  NSDictionary *parameters = source[FB_KEY_PARAMETERS];
  if (parameters && ![parameters isKindOfClass:NSDictionary.class]) {
    FBInvalidActionArgument(@"Pointer parameters must be an object", error);
    return nil;
  }
  NSString *type = parameters[FB_PARAMETERS_KEY_POINTER_TYPE] ?: FB_POINTER_TYPE_MOUSE;
  if ([type isEqual:FB_POINTER_TYPE_MOUSE] || [type isEqual:FB_POINTER_TYPE_TOUCH] || [type isEqual:FB_POINTER_TYPE_PEN]) {
    return type;
  }
  FBInvalidActionArgument([NSString stringWithFormat:@"Unsupported pointer type '%@' for action '%@'", type, source[FB_KEY_ID]], error);
  return nil;
}

static Class FBPointerItemClass(NSDictionary *actionItem, NSString *actionId, NSError **error)
{
  static NSDictionary<NSString *, Class> *classes;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    classes = @{
      FB_ACTION_ITEM_TYPE_POINTER_DOWN: FBPointerDownItem.class,
      FB_ACTION_ITEM_TYPE_POINTER_MOVE: FBPointerMoveItem.class,
      FB_ACTION_ITEM_TYPE_POINTER_UP: FBPointerUpItem.class,
      FB_ACTION_ITEM_TYPE_PAUSE: FBPointerPauseItem.class,
    };
  });
  id actionItemType = [actionItem objectForKey:FB_KEY_TYPE];
  if (![actionItemType isKindOfClass:NSString.class]) {
    NSString *description = [NSString stringWithFormat:@"The %@ property is mandatory to set for '%@' action item", FB_KEY_TYPE, actionItem];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  Class gestureItemClass = classes[actionItemType];
  if (nil == gestureItemClass) {
    NSString *description = [NSString stringWithFormat:@"'%@' action item type '%@' is not supported. Only the following action item types are supported: %@", actionId, actionItemType, [classes.allKeys sortedArrayUsingSelector:@selector(compare:)]];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  return gestureItemClass;
}

- (nullable FBW3CGestureItem *)gestureItemForAction:(NSDictionary *)actionItem
                                       forActionId:(NSString *)actionId
                                          previous:(nullable FBW3CGestureItem *)previous
                                            atTick:(NSUInteger)index
                         allowInitialPointerOrigin:(BOOL)allowInitialPointerOrigin
                                 coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                             error:(NSError **)error
{
  Class gestureItemClass = FBPointerItemClass(actionItem, actionId, error);
  if (!gestureItemClass) {
    return nil;
  }
  double start = self.tickOffsets[index].doubleValue;
  if (allowInitialPointerOrigin && !previous.atPosition && gestureItemClass == FBPointerMoveItem.class
      && [actionItem[FB_ACTION_ITEM_KEY_ORIGIN] isEqual:FB_ORIGIN_TYPE_POINTER]) {
    // A new mouse or pen starts at the viewport origin, even after leading pauses.
    NSMutableDictionary *initialMove = actionItem.mutableCopy;
    initialMove[FB_ACTION_ITEM_KEY_ORIGIN] = FB_ORIGIN_TYPE_VIEWPORT;
    actionItem = initialMove;
  }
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
    move.tickDuration = self.tickOffsets[index + 1].doubleValue - start;
    // Only an omitted duration inherits the tick. An explicit zero stays instantaneous.
    NSNumber *duration = actionItem[@"duration"];
    move.duration = duration ? duration.doubleValue : move.tickDuration;
  }
  return gestureItem;
}

- (nullable NSArray<XCPointerEventPath *> *)eventPathsWithGestureAction:(NSDictionary<NSString *, id> *)actionDescription
                                                         forActionId:(NSString *)actionId
                                                   coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                                               error:(NSError **)error
{
  NSString *pointerType = FBPointerType(actionDescription, error);
  if (!pointerType) {
    return nil;
  }
  BOOL isPen = [pointerType isEqual:FB_POINTER_TYPE_PEN];
  BOOL isMouse = [pointerType isEqual:FB_POINTER_TYPE_MOUSE];
  // validatedActionsWithError: has already excluded empty sources.
  NSArray *items = [self itemsByResolvingOriginsIn:actionDescription[FB_KEY_ACTIONS]];
  FBW3CGestureItemsChain *chain = [[FBW3CGestureItemsChain alloc] init];
  for (NSDictionary *action in items) {
    FBW3CGestureItem *item = [self gestureItemForAction:action
                                           forActionId:actionId
                                              previous:chain.items.lastObject
                                                atTick:chain.items.count
                             allowInitialPointerOrigin:(isMouse || isPen)
                                     coordinateContext:coordinateContext
                                                 error:error];
    if (!item) {
      return nil;
    }
    if (isMouse && [item isKindOfClass:FBPointerDownItem.class]) {
      self.hasMouseButton = YES;
    }
    [chain.items addObject:item];
  }

  if (isPen) {
    NSArray *samples = [FBW3CPenSample samplesForItems:chain.items error:error];
    if (!samples) {
      return nil;
    }
    if (samples.count) {
      if (self.penSamples) {
        FBUnsupportedAction(@"Only one active pen source is supported per request", error);
        return nil;
      }
      self.penSamples = samples;
    }
    return @[];
  }
  if (isMouse) {
    NSArray *paths = [chain asMouseEventPathsWithError:error];
    if (paths.count > 0) {
      if (self.hasMousePath) {
        FBUnsupportedAction(@"Only one active mouse source is supported per request", error);
        return nil;
      }
      self.hasMousePath = YES;
      // Recap tap planning only knows about fingers. Keep all sources together.
      self.taps = nil;
    }
    return paths;
  }
  if (self.taps && !FBCollectTaps(chain.items, actionId, self.taps)) {
    self.taps = nil;
  }
  return [chain asEventPathsWithError:error];
}

- (nullable NSArray<XCPointerEventPath *> *)eventPathsWithActionDescription:(NSDictionary<NSString *, id> *)actionDescription
                                                             forActionId:(NSString *)actionId
                                                       coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                                                   error:(NSError **)error
{
  id actionType = [actionDescription objectForKey:FB_KEY_TYPE];
  if (![actionType isKindOfClass:NSString.class] ||
      !([actionType isEqualToString:FB_ACTION_TYPE_POINTER]
        || ([XCPointerEvent.class fb_areKeyEventsSupported] && [actionType isEqualToString:FB_ACTION_TYPE_KEY]))) {
    NSString *description = [NSString stringWithFormat:@"Only actions of '%@' types are supported. '%@' is given instead for action with id '%@'", @[FB_ACTION_TYPE_POINTER, FB_ACTION_TYPE_KEY, FB_ACTION_TYPE_NONE], actionType, actionId];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  if ([actionType isEqualToString:FB_ACTION_TYPE_POINTER]) {
    return [self eventPathsWithGestureAction:actionDescription forActionId:actionId coordinateContext:coordinateContext error:error];
  }

  // A pause-only keyboard contributes to the clock without disabling tap planning.
  return [self eventPathsWithKeyAction:actionDescription forActionId:actionId error:error];
}

- (nullable NSDictionary<NSString *, id> *)singleKeyAction
{
  // Invalid sources (ids, duplicates) fall back to the regular path, which reports them.
  // Sources without actions are dropped there and do not affect the routing
  NSArray<NSDictionary<NSString *, id> *> *validated = [self validatedActionsWithError:nil];
  NSDictionary *keyboard = nil;
  BOOL hasSharedWait = NO;
  for (NSDictionary *source in validated) {
    if ([source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_KEY] && nil == keyboard) {
      keyboard = source;
      continue;
    }
    // Selenium adds an idle pointer source to keyboard sequences. It must not
    // disable the single-keyboard planner for modifiers and special keys.
    if (![source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_NONE]
        && !([source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_POINTER] && FBPointerType(source, nil))) {
      return nil;
    }
    for (NSDictionary *item in source[FB_KEY_ACTIONS]) {
      if (![item[FB_KEY_TYPE] isEqual:FB_ACTION_ITEM_TYPE_PAUSE]) {
        return nil;
      }
      hasSharedWait |= [item[@"duration"] doubleValue] > 0;
    }
  }
  if (nil == keyboard || !hasSharedWait) {
    return keyboard;
  }

  // The modifier planner dispatches separate records. Fold idle sources into
  // its delays, including ticks after the end of the keyboard sequence.
  NSArray<NSNumber *> *offsets = FBTickOffsets(validated);
  NSArray *items = keyboard[FB_KEY_ACTIONS];
  NSMutableArray *timed = [NSMutableArray array];
  for (NSUInteger i = 0; i + 1 < offsets.count; i++) {
    if (i < items.count && ![items[i][FB_KEY_TYPE] isEqual:FB_ACTION_ITEM_TYPE_PAUSE]) {
      [timed addObject:items[i]];
    }
    double delay = offsets[i + 1].doubleValue - offsets[i].doubleValue;
    if (delay > 0) {
      [timed addObject:@{FB_KEY_TYPE: FB_ACTION_ITEM_TYPE_PAUSE, @"duration": @(delay)}];
    }
  }
  NSMutableDictionary *result = keyboard.mutableCopy;
  result[FB_KEY_ACTIONS] = timed;
  return result.copy;
}

- (nullable NSArray<NSDictionary<NSString *, id> *> *)validatedActionsWithError:(NSError **)error
{
  NSMutableDictionary<NSString *, NSDictionary<NSString *, id> *> *actionsMapping = [NSMutableDictionary new];
  NSMutableArray<NSDictionary<NSString *, id> *> *validatedActions = [NSMutableArray new];
  for (NSDictionary<NSString *, id> *action in self.actions) {
    if (![action isKindOfClass:NSDictionary.class]) {
      FBInvalidActionArgument(@"Each action source must be an object", error);
      return nil;
    }
    id actionId = [action objectForKey:FB_KEY_ID];
    if (![actionId isKindOfClass:NSString.class] || 0 == [actionId length]) {
      if (error) {
        NSString *description = [NSString stringWithFormat:@"The mandatory action %@ field is missing or empty for '%@'", FB_KEY_ID, action];
        *error = [[FBErrorBuilder.builder withDescription:description] build];
      }
      return nil;
    }
    if (nil != [actionsMapping objectForKey:actionId]) {
      if (error) {
        NSString *description = [NSString stringWithFormat:@"Action %@ '%@' is not unique for '%@'", FB_KEY_ID, actionId, action];
        *error = [[FBErrorBuilder.builder withDescription:description] build];
      }
      return nil;
    }
    // Empty sources reserve their ids too
    [actionsMapping setObject:action forKey:actionId];
    NSArray<NSDictionary<NSString *, id> *> *actionItems = [action objectForKey:FB_KEY_ACTIONS];
    if (nil == actionItems) {
     NSString *description = [NSString stringWithFormat:@"It is mandatory to have at least one item defined for each action. Action with id '%@' contains none", actionId];
      if (error) {
        *error = [[FBErrorBuilder.builder withDescription:description] build];
      }
      return nil;
    }
    if (![actionItems isKindOfClass:NSArray.class]) {
      FBInvalidActionArgument(@"The actions property must be an array", error);
      return nil;
    }
    if (0 == actionItems.count) {
      [FBLogger logFmt:@"Action items in the action id '%@' had an empty array. Skipping the action.", actionId];
      continue;
    }

    NSDictionary *validated = FBValidatedSource(action, error);
    if (!validated) {
      return nil;
    }
    [validatedActions addObject:validated];
  }
  return validatedActions.copy;
}

#pragma mark - Record preparation and dispatch

- (BOOL)actionsRequireDisplay:(NSArray<NSDictionary<NSString *, id> *> *)actions
{
  for (NSDictionary<NSString *, id> *action in actions) {
    if (![action[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_POINTER]) {
      continue;
    }
    for (NSDictionary *item in action[FB_KEY_ACTIONS]) {
      if (![item[FB_KEY_TYPE] isEqual:FB_ACTION_ITEM_TYPE_PAUSE]) {
        return YES;
      }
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

// The fallback may reorder paths by lift time. Build the stream from
// the original path/tap pairs, whether this group stands alone or repeats.
- (void)addTouchGroup:(NSArray<FBW3CTap *> *)taps
                paths:(NSArray<XCPointerEventPath *> *)paths
             toRecord:(XCSynthesizedEventRecord *)record
{
  self.holdPaths = FBAddEventPaths(record, paths, taps);
  self.touchSteps = self.holdPaths ? nil : FBStationaryTouchSteps(paths, taps);
  if (self.holdPaths.firstObject.maximumOffset > FBMillisToSeconds(MAX_ACTIONS_PAUSES_MS)) {
    self.holdPaths = nil;
  }
}

- (BOOL)isStandaloneHover:(NSArray<XCPointerEventPath *> *)paths
{
  return self.hasMousePath && !self.hasMouseButton && paths.count == 1;
}

// XCTest starts a lone mouse path at its first event, ignoring the initial
// offset. Wait for that tick in WDA and give XCTest a zero-based path.
// Other active sources must stay on the original shared clock.
- (void)prepareHoverDelayForPaths:(NSArray<XCPointerEventPath *> *)paths
{
  self.hoverDelay = 0;
  if (![self isStandaloneHover:paths]) {
    return;
  }
  NSArray<XCPointerEvent *> *events = paths.firstObject.pointerEvents;
  NSTimeInterval delay = events.firstObject.offset;
  if (delay > 0 && [events.firstObject respondsToSelector:@selector(setOffset:)]) {
    self.hoverDelay = delay;
    for (XCPointerEvent *event in events) {
      event.offset -= delay;
    }
  }
}

// A pen cannot use the touch fallback. Finish validation and composition
// before retaining the player used to dispatch this specific record.
- (nullable XCSynthesizedEventRecord *)penRecordForContext:(FBGestureCoordinateContext *)context
                                              orientation:(UIInterfaceOrientation)orientation
                                                    error:(NSError **)error
{
  double durationMs = self.tickOffsets.lastObject.doubleValue;
  if (durationMs > MAX_ACTIONS_PAUSES_MS) {
    FBInvalidActionArgument(@"Pen actions must not exceed 300 seconds", error);
    return nil;
  }
  FBW3CTouchStream *player = [FBW3CTouchStream streamForContext:context];
  NSArray<FBW3CPenSample *> *samples = self.penSamples;
  XCSynthesizedEventRecord *record = [player recordForPenSamples:samples orientation:orientation];
  if (!record) {
    FBUnsupportedAction(@"Pen input requires an iPad main display with compatible Recap and stylus APIs", error);
    return nil;
  }
  _trailingPause = MAX(0, FBMillisToSeconds(durationMs) - samples.lastObject.offset);
  self.penSamples = nil;
  self.penStream = player;
  return record;
}

- (nullable NSArray<XCPointerEventPath *> *)pathsForActions:(NSArray<NSDictionary *> *)actions
                                                   context:(FBGestureCoordinateContext *)coordinateContext
                                                 lastEvent:(NSTimeInterval *)lastEventOffset
                                                     error:(NSError **)error
{
  NSTimeInterval lastEvent = 0;
  BOOL hasText = NO;
  BOOL hasPointer = NO;
  NSMutableArray<XCPointerEventPath *> *paths = [NSMutableArray array];
  for (NSDictionary<NSString *, id> *actionDescription in actions) {
    if ([actionDescription[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_NONE]) {
      continue;
    }
    NSString *actionId = actionDescription[FB_KEY_ID];
    NSArray<XCPointerEventPath *> *eventPaths = [self eventPathsWithActionDescription:actionDescription
                                                                         forActionId:actionId
                                                                   coordinateContext:coordinateContext
                                                                               error:error];
    if (nil == eventPaths) {
      return nil;
    }
    // Text paths include XCTest's typing time in maximumOffset. The final
    // key release, like a finger lift, starts the trailing pause.
    if ([actionDescription[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_KEY]) {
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
  *lastEventOffset = lastEvent;
  return paths;
}

- (BOOL)validatePausesForGroups:(NSArray<NSArray<FBW3CTap *> *> *)groups
                      lastEvent:(NSTimeInterval)lastEvent
                          error:(NSError **)error
{
  NSArray<NSNumber *> *offsets = self.tickOffsets;
  // Compare whole milliseconds so rounding XCTest offsets cannot reject a wait at the limit.
  double trailingMs = MAX(0, offsets.lastObject.doubleValue - round(lastEvent * 1000.0));
  if (trailingMs + round(self.hoverDelay * 1000.0) > MAX_ACTIONS_PAUSES_MS) {
    FBInvalidActionArgument([NSString stringWithFormat:@"Trailing pauses and any leading hover delay must not exceed %@ seconds",
                             @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
    return NO;
  }
  _trailingPause = FBMillisToSeconds(trailingMs);
  if (groups.count > 1 && FBIdleTimeBetweenTapRecords(groups, offsets) > MAX_ACTIONS_PAUSES_MS) {
    FBInvalidActionArgument([NSString stringWithFormat:@"Total waits between tap records must not exceed %@ seconds",
                             @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
    return NO;
  }
  return YES;
}

- (nullable XCSynthesizedEventRecord *)synthesizeWithError:(NSError **)error
{
  self.penSamples = nil;
  self.penStream = nil;
  self.hasMousePath = NO;
  self.hasMouseButton = NO;
  self.tapGroups = @[];
  self.joinedHoldSteps = nil;
  self.holdPaths = nil;
  self.touchSteps = nil;
  NSArray<NSDictionary<NSString *, id> *> *actions = [self validatedActionsWithError:error];
  if (nil == actions) {
    return nil;
  }
  NSArray<NSNumber *> *offsets = FBTickOffsets(actions);
  self.tickOffsets = offsets;
  _trailingPause = 0;
  self.taps = [NSMutableArray array];
  // A fresh context owns routing and anchors for every pointer source in this command.
  FBGestureCoordinateContext *coordinateContext = [FBGestureCoordinateContext
    contextWithDisplayRequired:[self actionsRequireDisplay:actions] error:error];
  if (nil == coordinateContext) {
    return nil;
  }
  XCSynthesizedEventRecord *eventRecord = [self eventRecordForContext:coordinateContext error:error];
  if (nil == eventRecord) {
    return nil;
  }
  NSTimeInterval lastEvent;
  NSArray<XCPointerEventPath *> *paths = [self pathsForActions:actions context:coordinateContext
                                                    lastEvent:&lastEvent error:error];
  if (!paths) {
    return nil;
  }
  if (self.penSamples) {
    if (paths.count) {
      FBUnsupportedAction(@"Pen strokes cannot be combined with other active input sources", error);
      return nil;
    }
    return [self penRecordForContext:coordinateContext orientation:eventRecord.interfaceOrientation error:error];
  }
  NSArray<NSArray<FBW3CTap *> *> *groups = FBGroupTaps(self.taps);
  [self prepareHoverDelayForPaths:paths];
  if (groups.count == 1) {
    [self addTouchGroup:self.taps paths:paths toRecord:eventRecord];
  } else {
    // Validate timing now. Independent groups are rebuilt at dispatch.
    for (XCPointerEventPath *path in paths) {
      [eventRecord addPointerEventPath:path];
    }
  }
  if (groups.count > 1) {
    self.joinedHoldSteps = FBJoinedHoldSteps(paths, self.taps, groups, offsets);
  }
  self.taps = nil;
  self.tapContext = coordinateContext;
  if (![self validatePausesForGroups:groups lastEvent:lastEvent error:error]) {
    return nil;
  }
  if (groups.count > 1) {
    self.tapGroups = groups;
    self.tapOrientation = eventRecord.interfaceOrientation;
  }
  return eventRecord;
}

- (nullable FBW3CTouchStream *)touchStream
{
  return [FBW3CTouchStream streamForContext:self.tapContext];
}

- (nullable XCSynthesizedEventRecord *)recordForStream:(FBW3CTouchStream *)stream
{
  NSArray<XCPointerEventPath *> *hold = self.holdPaths;
  if (hold) {
    return [stream recordForHold:hold];
  }
  NSArray<FBTouchStep *> *steps = self.touchSteps;
  return steps ? [stream recordForSteps:steps] : nil;
}

// No events have been sent yet. Let orientation changes settle during a
// requested pause and refresh the resolved coordinates once if needed.
- (nullable XCSynthesizedEventRecord *)hoverRecordAfterDelay:(XCSynthesizedEventRecord *)record
                                                       error:(NSError **)error
{
  [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:self.hoverDelay]];
  if (self.application.interfaceOrientation == record.interfaceOrientation) {
    return record;
  }
  XCSynthesizedEventRecord *updated = [self synthesizeWithError:error];
  if (updated && self.application.interfaceOrientation != updated.interfaceOrientation) {
    [[[FBErrorBuilder builder] withDescription:@"The interface rotated again while preparing the hover"] buildError:error];
    return nil;
  }
  return updated;
}

// The only playback decision. A rejected dispatch may already have
// delivered touches, so fallback must happen before calling XCTest.
- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record
                     stream:(XCSynthesizedEventRecord *)stream
                     player:(nullable FBW3CTouchStream *)player
                      error:(NSError **)error
{
  if (stream) {
    return [player dispatchRecord:stream error:error];
  }
  // Hover does not generate the button event XCTest normally waits up to
  // five seconds to confirm. Bound only the confirmation, never the move.
  if ([self isStandaloneHover:record.eventPaths]) {
    if (self.hoverDelay > 0) {
      record = [self hoverRecordAfterDelay:record error:error];
      if (!record) {
        return NO;
      }
    }
    id proxy = FBXCTestDaemonsProxy.eventSynthesisProxy;
    if (proxy) {
      return [FBXCTestDaemonsProxy synthesizeEventWithRecord:record proxy:proxy confirmationInterval:0.1 error:error];
    }
  }
  return [FBXCTestDaemonsProxy synthesizeEventWithRecord:record wakeOnCompletion:self.hasRepeatedTaps error:error];
}

- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record error:(NSError **)error
{
  if (self.penStream) {
    return [self.penStream dispatchRecord:record error:error];
  }
  FBW3CTouchStream *player = self.holdPaths || self.touchSteps ? self.touchStream : nil;
  XCSynthesizedEventRecord *stream = player ? [self recordForStream:player] : nil;
  return [self dispatchTouchRecord:record stream:stream player:player error:error];
}

- (BOOL)hasRepeatedTaps
{
  return self.tapGroups.count > 1;
}

#pragma mark - Repeated taps

// Preparation time counts toward the gap before the next input.
static BOOL FBWaitUntil(NSTimeInterval deadline)
{
  NSTimeInterval remaining = deadline - NSProcessInfo.processInfo.systemUptime;
  if (remaining <= 0) {
    return NO;
  }
  [NSThread sleepForTimeInterval:remaining];
  return YES;
}

// Bound how far ahead positions are committed to XCTest. A longer wait
// or a fresh element lookup needs a new record and a new orientation check.
static NSUInteger FBLastBatchedLift(NSArray<FBW3CTap *> *group, BOOL firstGroup, BOOL *staggered)
{
  // Groups are sorted by press tick. All fingers must press before
  // any of them lifts, but the first finger need not lift last.
  NSUInteger lastLift = 0;
  *staggered = NO;
  for (FBW3CTap *tap in group) {
    if (tap.up <= group.lastObject.down) {
      return NSNotFound;
    }
    *staggered |= tap.down != group.firstObject.down || tap.up != group.firstObject.up;
    lastLift = MAX(lastLift, tap.up);
    // A preceding tap may have moved the target.
    if (!firstGroup) {
      for (FBPointerMoveItem *move in tap.moves) {
        if ([move.actionItem[FB_ACTION_ITEM_KEY_ORIGIN] isKindOfClass:XCUIElement.class]) {
          return NSNotFound;
        }
      }
    }
  }
  return lastLift;
}

- (NSUInteger)tapGroupCountForRecordAtIndex:(NSUInteger)index usingStream:(BOOL)usingStream
{
  NSUInteger fingers = self.tapGroups[index].count;
  if (fingers > (usingStream ? FBMaxStreamFingers : 2)) {
    return 1;
  }
  double start = self.tickOffsets[self.tapGroups[index].firstObject.down].doubleValue;
  double previous = start;
  BOOL batchStaggered = NO;
  NSUInteger count = 0;
  NSUInteger limit = MIN(self.tapGroups.count - index, FBMaxTapGroupsPerRecord);
  for (; count < limit; count++) {
    NSArray<FBW3CTap *> *group = self.tapGroups[index + count];
    if (group.count > FBMaxStreamFingers) {
      break;
    }
    BOOL staggered;
    NSUInteger lastLift = FBLastBatchedLift(group, count == 0, &staggered);
    // Indexed lifts expect one event per step. Synchronized long presses
    // can add a stationary sample, so keep their streams separate.
    if (lastLift == NSNotFound || (!usingStream && staggered) || (count > 0 && staggered != batchStaggered)) {
      break;
    }
    double down = self.tickOffsets[group.firstObject.down].doubleValue;
    double up = self.tickOffsets[lastLift].doubleValue;
    if ((!usingStream && (group.count != fingers || up > start))
        || down - previous > FBMaxTapGapMs || up - down > FBMaxTapHoldMs
        || up - start > FBMaxTapStreamMs) {
      break;
    }
    batchStaggered = staggered;
    previous = up;
  }
  return MAX(count, 1u);
}

// For an explicit center offset, the normalized anchor is independent of
// the element size. A fresh snapshot checks existence and a nonempty frame
// without fetching exists, frame and wdFrame separately between touches.
- (nullable XCUICoordinate *)tapCoordinateForMove:(FBPointerMoveItem *)move error:(NSError **)error
{
  NSDictionary *item = move.actionItem;
  if (self.tapContext.usesWindowCoordinates || ![item[FB_ACTION_ITEM_KEY_X] isEqual:@0]
      || ![item[FB_ACTION_ITEM_KEY_Y] isEqual:@0]) {
    return [move positionWithError:error];
  }
  XCUIElement *element = item[FB_ACTION_ITEM_KEY_ORIGIN];
  // Use the same stale-element exception as other WDA snapshot lookups.
  if (CGRectIsEmpty(element.fb_standardSnapshot.frame)) {
    [[[FBErrorBuilder builder] withDescriptionFormat:
      @"The element '%@' is not visible on the screen and thus is not interactable", element.description] buildError:error];
    return nil;
  }
  return [element coordinateWithNormalizedOffset:CGVectorMake(0.5, 0.5)];
}

- (void)updateTapOrientation:(UIInterfaceOrientation)orientation
{
  if (orientation != self.tapOrientation) {
    self.tapOrientation = orientation;
    [self.tapContext invalidateWindowAnchors];
  }
}

- (nullable FBW3CTapPosition *)positionForTap:(FBW3CTap *)tap
                                    previous:(nullable FBW3CTapPosition *)previous
                                        base:(NSTimeInterval)base
                                  groupStart:(double)start
                                       error:(NSError **)error
{
  if (tap.moves.count == 0) {
    return previous;
  }
  FBW3CTapPosition *position = [FBW3CTapPosition new];
  position.viewportOrigin = previous.viewportOrigin;
  CGPoint point = previous ? previous.point : CGPointZero;
  for (FBPointerMoveItem *move in tap.moves) {
    id origin = move.actionItem[FB_ACTION_ITEM_KEY_ORIGIN];
    BOOL relative = [origin isEqual:FB_ORIGIN_TYPE_POINTER];
    BOOL element = [origin isKindOfClass:XCUIElement.class];
    // Both an element and an offset from a resolved element depend on the
    // display at the move tick. Viewport offsets can be added in advance.
    if (element || (relative && !position.viewportOrigin)) {
      FBWaitUntil(base + FBMillisToSeconds(MIN(move.offset, start)));
    }
    if (relative) {
      CGPoint delta = FBMoveOffset(move.actionItem);
      if (!position.viewportOrigin) {
        delta = FBScreenDelta(delta, self.application.interfaceOrientation);
      }
      point.x += delta.x;
      point.y += delta.y;
    } else if (element) {
      if (self.tapContext.usesWindowCoordinates && [origin elementType] == XCUIElementTypeApplication) {
        [self updateTapOrientation:self.application.interfaceOrientation];
      }
      XCUICoordinate *coordinate = [self tapCoordinateForMove:move error:error];
      if (nil == coordinate) {
        return nil;
      }
      position.viewportOrigin = nil;
      point = coordinate.screenPoint;
    } else {
      position.viewportOrigin = move;
      point = FBMoveOffset(move.actionItem);
    }
  }
  position.point = point;
  // Use the idle part of a gap for the window lookup. Dispatch checks
  // orientation again in case it changes during the remaining wait.
  if (!position.viewportOrigin || base + FBMillisToSeconds(start) <= NSProcessInfo.processInfo.systemUptime) {
    return position;
  }
  [self updateTapOrientation:self.application.interfaceOrientation];
  return [position screenPointForOrientation:self.tapOrientation error:error] ? position : nil;
}

- (nullable XCSynthesizedEventRecord *)tapRecordAtIndex:(NSUInteger)index
                                                 count:(NSUInteger)count
                                              deadline:(NSTimeInterval)deadline
                                                 start:(double)start
                                           usingStream:(BOOL)usingStream
                                                 error:(NSError **)error
{
  // The command already validated the selected display. Avoid another
  // main-screen lookup between taps on a single display.
  BOOL useMainScreen = !self.tapContext.usesWindowCoordinates;
  for (NSUInteger attempt = 0; attempt < 2; attempt++) {
    XCSynthesizedEventRecord *record = useMainScreen
      ? [self mainScreenEventRecord]
      : [self eventRecordForContext:self.tapContext error:error];
    if (nil == record) {
      return nil;
    }
    [self updateTapOrientation:record.interfaceOrientation];
    BOOL rotated = NO;
    BOOL instantFallback = count > 1 && !usingStream;
    NSMutableArray<FBW3CTap *> *batch = usingStream && count > 1 ? [NSMutableArray array] : nil;
    for (NSUInteger i = 0; i < count; i++) {
      NSArray<FBW3CTap *> *group = self.tapGroups[index + i];
      NSMutableArray<XCPointerEventPath *> *paths = [NSMutableArray arrayWithCapacity:group.count];
      for (FBW3CTap *tap in group) {
        BOOL needsLookup = [tap.position needsLookupForOrientation:self.tapOrientation];
        NSValue *position = [tap.position screenPointForOrientation:self.tapOrientation error:error];
        if (nil == position) {
          return nil;
        }
        // A window lookup can run the main loop. Check before another
        // lookup can rotate us back and hide a change of orientation.
        if (needsLookup && self.application.interfaceOrientation != self.tapOrientation) {
          rotated = YES;
          break;
        }
        // Only ordinary XCTest paths need 1 ms between simultaneous
        // edges. A Recap stream preserves their order at equal offsets.
        double down = instantFallback ? 2 * (double)i : self.tickOffsets[tap.down].doubleValue - start;
        double up = instantFallback ? down + 1 : self.tickOffsets[tap.up].doubleValue - start;
        XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTouchAtPoint:position.CGPointValue
                                                                           offset:FBMillisToSeconds(down)];
        [path liftUpAtOffset:FBMillisToSeconds(up)];
        [paths addObject:path];
      }
      if (rotated) {
        break;
      }
      if (count == 1) {
        [self addTouchGroup:group paths:paths toRecord:record];
      } else {
        // A stream requires the original press order. The ordinary
        // multi-group fallback contains synchronized instant taps only.
        [batch addObjectsFromArray:group];
        for (XCPointerEventPath *path in paths) {
          [record addPointerEventPath:path];
        }
      }
    }
    // Build during the pause, then recheck the orientation if we had to wait.
    if (!rotated && FBWaitUntil(deadline)) {
      rotated = self.application.interfaceOrientation != record.interfaceOrientation;
    }
    // Retry only the unsent record, without replaying relative moves.
    if (!rotated) {
      if (batch) {
        self.holdPaths = nil;
        self.touchSteps = FBTouchSteps(record.eventPaths, batch, FBMaxTapStreamMs);
      }
      return record;
    }
  }
  [[[FBErrorBuilder builder] withDescription:@"The interface kept rotating while resolving tap coordinates"]
    buildError:error];
  return nil;
}

// A live element, a relative move or a long rest needs the usual per-record
// lookup. Only short, synchronized viewport taps can share a fixed timeline.
- (BOOL)canJoinViewportBatches
{
  if (!self.hasRepeatedTaps
      || [self tapGroupCountForRecordAtIndex:0 usingStream:YES] == self.tapGroups.count) {
    return NO;
  }
  double previousLift = 0;
  for (NSArray<FBW3CTap *> *group in self.tapGroups) {
    FBW3CTap *first = group.firstObject;
    double down = self.tickOffsets[first.down].doubleValue;
    double up = self.tickOffsets[first.up].doubleValue;
    double gap = down - previousLift;
    double hold = up - down;
    if (group.count > FBMaxStreamFingers || gap < 0 || gap > FBMaxJoinedGapMs
        || hold <= 0 || hold > FBMaxJoinedHoldMs) {
      return NO;
    }
    for (FBW3CTap *tap in group) {
      if (tap.down != first.down || tap.up != first.up || tap.moves.count != 1
          || !FBIsViewportMove(tap.moves.firstObject)) {
        return NO;
      }
    }
    previousLift = up;
  }
  return YES;
}

// Each eligible tap has one absolute move. Share its screen lookup only
// within this attempt. The fallback resolves each tap again at dispatch.
- (void)prepareViewportPositions
{
  NSMutableDictionary<NSValue *, FBW3CTapPosition *> *positions = [NSMutableDictionary dictionary];
  for (NSArray<FBW3CTap *> *group in self.tapGroups) {
    for (FBW3CTap *tap in group) {
      FBPointerMoveItem *move = tap.moves.firstObject;
      CGPoint point = FBMoveOffset(move.actionItem);
      NSValue *key = [NSValue valueWithCGPoint:point];
      FBW3CTapPosition *position = positions[key];
      if (!position) {
        position = [FBW3CTapPosition new];
        position.viewportOrigin = move;
        position.point = point;
        positions[key] = position;
      }
      tap.position = position;
    }
  }
}

// Keep each batch's normal path validation, but use the original tick
// timestamps for playback. Summing rounded offsets can turn a zero gap
// into a negative delay at a batch boundary.
- (nullable XCSynthesizedEventRecord *)continuousRecordForPlayer:(FBW3CTouchStream *)player
{
  NSArray<FBTouchStep *> *holdSteps = self.joinedHoldSteps;
  if (holdSteps) {
    return [player recordForSteps:holdSteps];
  }
  UIInterfaceOrientation orientation = self.application.interfaceOrientation;
  [self updateTapOrientation:orientation];
  [self prepareViewportPositions];
  NSMutableArray<FBTouchStep *> *timeline = [NSMutableArray array];
  for (NSUInteger index = 0; index < self.tapGroups.count;) {
    @autoreleasepool {
      NSUInteger count = [self tapGroupCountForRecordAtIndex:index usingStream:YES];
      double start = self.tickOffsets[self.tapGroups[index].firstObject.down].doubleValue;
      XCSynthesizedEventRecord *record = [self tapRecordAtIndex:index count:count deadline:0 start:start
                                                   usingStream:YES error:NULL];
      NSArray<FBTouchStep *> *steps = self.touchSteps;
      if (!record || self.tapOrientation != orientation || steps.count != 2 * count) {
        return nil;
      }
      for (NSUInteger i = 0; i < count; i++) {
        FBW3CTap *first = self.tapGroups[index + i].firstObject;
        steps[2 * i].offset = FBMillisToSeconds(self.tickOffsets[first.down].doubleValue);
        steps[2 * i + 1].offset = FBMillisToSeconds(self.tickOffsets[first.up].doubleValue);
      }
      [timeline addObjectsFromArray:steps];
      index += count;
    }
  }
  return [player recordForSteps:timeline];
}

- (BOOL)performRepeatedTapsWithError:(NSError **)error
{
  FBW3CTouchStream *player = (self.joinedHoldSteps || [self canJoinViewportBatches]) ? self.touchStream : nil;
  XCSynthesizedEventRecord *stream = player ? [self continuousRecordForPlayer:player] : nil;
  // Decide before dispatch. Retrying a failed stream could duplicate a tap.
  BOOL useStream = stream && self.application.interfaceOrientation == self.tapOrientation;
  BOOL sent = useStream ? [player dispatchRecord:stream error:error] : [self performSeparateTapRecordsWithError:error];
  if (sent && self.trailingPause > 0) {
    [NSThread sleepForTimeInterval:self.trailingPause];
  }
  return sent;
}

- (BOOL)performSeparateTapRecordsWithError:(NSError **)error
{
  // synthesizeWithError: has already validated every input, including the
  // last element origin. Re-resolve later element moves after prior taps.
  NSMutableDictionary<NSString *, FBW3CTapPosition *> *positions = [NSMutableDictionary dictionary];
  NSTimeInterval base = NSProcessInfo.processInfo.systemUptime;
  NSUInteger index = 0;
  BOOL splitBatch = NO;
  while (index < self.tapGroups.count) {
    FBW3CTouchStream *player = self.touchStream;
    NSUInteger count = splitBatch ? 1 : [self tapGroupCountForRecordAtIndex:index usingStream:player != nil];
    BOOL batch = player && count > 1;
    // Keep speculative positions local until we have composed the stream.
    NSMutableDictionary *nextPositions = batch ? [NSMutableDictionary dictionary] : positions;
    double start = self.tickOffsets[self.tapGroups[index].firstObject.down].doubleValue;
    for (NSUInteger i = 0; i < count; i++) {
      for (FBW3CTap *tap in self.tapGroups[index + i]) {
        tap.position = [self positionForTap:tap
                                   previous:nextPositions[tap.source] ?: positions[tap.source]
                                       base:base
                                 groupStart:start
                                      error:error];
        if (nil == tap.position) {
          return NO;
        }
        nextPositions[tap.source] = tap.position;
      }
    }
    XCSynthesizedEventRecord *record = [self tapRecordAtIndex:index
                                                       count:count
                                                    deadline:base + FBMillisToSeconds(start)
                                                       start:start
                                                 usingStream:player != nil
                                                       error:error];
    if (nil == record) {
      return NO;
    }
    XCSynthesizedEventRecord *stream = player ? [self recordForStream:player] : nil;
    if (batch && !stream) {
      // No events were sent. Retry the first group in isolation from
      // committed positions, then resume batching at the next group.
      splitBatch = YES;
      continue;
    }
    if (batch) {
      [positions addEntriesFromDictionary:nextPositions];
    }
    splitBatch = NO;
    index += count;
    if (![self dispatchTouchRecord:record stream:stream player:player error:error]) {
      return NO;
    }
    // The callback does not tell us when XCTest started injecting input.
    // Count the full idle gap from completion, just like a trailing pause.
    NSUInteger lift = FBLastLiftInGroup(self.tapGroups[index - 1]);
    base = NSProcessInfo.processInfo.systemUptime - FBMillisToSeconds(self.tickOffsets[lift].doubleValue);
  }
  return YES;
}

@end
#endif

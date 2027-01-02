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
#import "FBW3CPen.h"
#import "FBW3CTouchStream.h"
#import "FBMacros.h"
#import "FBProtocolHelpers.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CActionsHelpers.h"
#import "FBW3CPointerItems.h"
#import "FBXCodeCompatibility.h"
#import "XCUIElement.h"
#import "XCUIElement+FBUtilities.h"
#import "XCSynthesizedEventRecord.h"
#import "XCPointerEventPath.h"
#import "XCPointerEvent.h"
#import "XCUIScreen.h"

#pragma mark - Stationary contacts

// Validation has already checked the coordinate pair. A relative move
// without offsets leaves both axes unchanged.
static CGPoint FBMoveOffset(NSDictionary *move)
{
  return CGPointMake([move[FB_ACTION_ITEM_KEY_X] doubleValue], [move[FB_ACTION_ITEM_KEY_Y] doubleValue]);
}

// Map viewport vectors to XCTest's portrait axes. The inverse maps an
// element hit point back to the viewport after subtracting its origin.
static CGAffineTransform FBScreenAxes(UIInterfaceOrientation orientation)
{
  switch (orientation) {
    case UIInterfaceOrientationLandscapeLeft:
      return CGAffineTransformMake(0, -1, 1, 0, 0, 0);
    case UIInterfaceOrientationLandscapeRight:
      return CGAffineTransformMake(0, 1, -1, 0, 0, 0);
    case UIInterfaceOrientationPortraitUpsideDown:
      return CGAffineTransformMakeScale(-1, -1);
    case UIInterfaceOrientationUnknown:
    case UIInterfaceOrientationPortrait:
    default:
      return CGAffineTransformIdentity;
  }
}

// Keep every pointer in viewport points. Only the cached XCTest point
// depends on orientation, even when the move was relative to an element.
@interface FBW3CTapPosition : NSObject
@property (nonatomic) CGPoint point;
@property (nonatomic) FBPointerMoveItem *viewportOrigin;
@property (nonatomic, nullable) NSValue *screenPoint;
@property (nonatomic) UIInterfaceOrientation orientation;
- (FBW3CTapPosition *)positionByAddingOffset:(CGPoint)offset;
@end

@implementation FBW3CTapPosition

- (FBW3CTapPosition *)positionByAddingOffset:(CGPoint)offset
{
  if (CGPointEqualToPoint(offset, CGPointZero)) {
    return self;
  }
  FBW3CTapPosition *result = [FBW3CTapPosition new];
  result.viewportOrigin = self.viewportOrigin;
  result.point = CGPointMake(self.point.x + offset.x, self.point.y + offset.y);
  if (self.screenPoint) {
    CGPoint delta = CGPointApplyAffineTransform(offset, FBScreenAxes(self.orientation));
    CGPoint screen = self.screenPoint.CGPointValue;
    result.screenPoint = [NSValue valueWithCGPoint:CGPointMake(screen.x + delta.x, screen.y + delta.y)];
    result.orientation = self.orientation;
  }
  return result;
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
@property (nonatomic) BOOL hasMousePath;
@property (nonatomic) BOOL hasMouseButton;
@property (nonatomic, nullable) NSMutableArray<FBW3CTap *> *taps;
@property (nonatomic, copy) NSArray<NSArray<FBW3CTap *> *> *tapGroups;
@property (nonatomic, nullable) NSArray<FBTouchStep *> *joinedHoldSteps;
@property (nonatomic) FBGestureCoordinateContext *tapContext;
@property (nonatomic) UIInterfaceOrientation tapOrientation;
@property (nonatomic, nullable) NSArray<XCPointerEventPath *> *holdPaths;
@property (nonatomic, nullable) NSArray<FBTouchStep *> *touchSteps;
@end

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
                         allowInitialPointerOrigin:(BOOL)allowInitialPointerOrigin
                                 coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                             error:(NSError **)error
{
  Class gestureItemClass = FBPointerItemClass(action.kind);
  NSDictionary *actionItem = [self itemByResolvingOrigin:action.actionItem];
  double start = action.offset;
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
    move.tickDuration = action.tickDuration;
    move.duration = action.duration;
  }
  return gestureItem;
}

- (nullable NSArray<XCPointerEventPath *> *)eventPathsForPointer:(FBW3CInputSource *)source
                                                   coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                                               error:(NSError **)error
{
  BOOL isPen = source.kind == FBW3CSourcePen;
  BOOL isMouse = source.kind == FBW3CSourceMouse;
  FBW3CGestureItemsChain *chain = [[FBW3CGestureItemsChain alloc] init];
  for (FBW3CAction *action in source.items) {
    FBW3CGestureItem *item = [self gestureItemForAction:action
                                              previous:chain.items.lastObject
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
  if (self.taps && !FBCollectTaps(chain.items, source.identifier, self.taps)) {
    self.taps = nil;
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
  double durationMs = self.timeline.tickOffsets.lastObject.doubleValue;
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

- (nullable NSArray<XCPointerEventPath *> *)pathsForActions:(NSArray<FBW3CInputSource *> *)actions
                                                   context:(FBGestureCoordinateContext *)coordinateContext
                                                 lastEvent:(NSTimeInterval *)lastEventOffset
                                                     error:(NSError **)error
{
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
  *lastEventOffset = lastEvent;
  return paths;
}

- (BOOL)validatePausesForGroups:(NSArray<NSArray<FBW3CTap *> *> *)groups
                      lastEvent:(NSTimeInterval)lastEvent
                          error:(NSError **)error
{
  NSArray<NSNumber *> *offsets = self.timeline.tickOffsets;
  // Compare whole milliseconds so rounding XCTest offsets cannot reject a wait at the limit.
  double trailingMs = MAX(0, offsets.lastObject.doubleValue - round(lastEvent * 1000.0));
  if (trailingMs + round(self.hoverDelay * 1000.0) > MAX_ACTIONS_PAUSES_MS) {
    FBInvalidActionArgument([NSString stringWithFormat:@"Trailing pauses and any leading hover delay must not exceed %@ seconds",
                             @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
    return NO;
  }
  if (groups.count > 1 && FBIdleTimeBetweenTapRecords(groups, offsets) > MAX_ACTIONS_PAUSES_MS) {
    FBInvalidActionArgument([NSString stringWithFormat:@"Total waits between tap records must not exceed %@ seconds",
                             @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
    return NO;
  }
  _trailingPause = FBMillisToSeconds(trailingMs);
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
  FBW3CActionTimeline *timeline = [self timelineWithError:error];
  if (!timeline) {
    return nil;
  }
  NSArray<FBW3CInputSource *> *actions = timeline.sources;
  NSArray<NSNumber *> *offsets = timeline.tickOffsets;
  _trailingPause = 0;
  self.taps = [NSMutableArray array];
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

- (nullable FBW3CTouchStream *)playerForTouchRecord
{
  return self.holdPaths || self.touchSteps ? self.touchStream : nil;
}

- (BOOL)hasRepeatedTaps
{
  return self.tapGroups.count > 1;
}

#pragma mark - Repeated taps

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
  double start = self.timeline.tickOffsets[self.tapGroups[index].firstObject.down].doubleValue;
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
    double down = self.timeline.tickOffsets[group.firstObject.down].doubleValue;
    double up = self.timeline.tickOffsets[lastLift].doubleValue;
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

// A lookup can run the main loop. Discard both caches immediately, even
// if the interface turns back before the next record is created.
- (BOOL)tapLookupIsStable
{
  if (self.application.interfaceOrientation == self.tapOrientation) {
    return YES;
  }
  [self.tapContext invalidateWindowAnchors];
  return NO;
}

// A successful but interrupted lookup leaves the point unresolved. An
// early lookup can defer to dispatch, while dispatch retries the record.
- (BOOL)resolveTapPosition:(FBW3CTapPosition *)position error:(NSError **)error
{
  if (position.screenPoint && position.orientation == self.tapOrientation) {
    return YES;
  }
  XCUICoordinate *coordinate = [position.viewportOrigin hitpointWithElement:nil
                                                           positionOffset:[NSValue valueWithCGPoint:position.point]
                                                                    error:error];
  if (!coordinate) {
    return NO;
  }
  CGPoint screen = coordinate.screenPoint;
  position.screenPoint = [self tapLookupIsStable] ? [NSValue valueWithCGPoint:screen] : nil;
  position.orientation = self.tapOrientation;
  return YES;
}

- (nullable FBW3CTapPosition *)positionForElementMove:(FBPointerMoveItem *)move error:(NSError **)error
{
  for (NSUInteger attempt = 0; attempt < 2; attempt++) {
    [self updateTapOrientation:self.application.interfaceOrientation];
    XCUICoordinate *coordinate = [self tapCoordinateForMove:move error:error];
    if (!coordinate) {
      return nil;
    }
    CGPoint screen = coordinate.screenPoint;
    if (![self tapLookupIsStable]) {
      continue;
    }
    // Use the selected window's actual origin, including any screen offset.
    XCUICoordinate *origin = [move hitpointWithElement:nil
                                       positionOffset:[NSValue valueWithCGPoint:CGPointZero]
                                                error:error];
    if (!origin) {
      return nil;
    }
    CGPoint zero = origin.screenPoint;
    if (![self tapLookupIsStable]) {
      continue;
    }
    CGPoint delta = CGPointMake(screen.x - zero.x, screen.y - zero.y);
    FBW3CTapPosition *position = [FBW3CTapPosition new];
    position.viewportOrigin = move;
    position.point = CGPointApplyAffineTransform(delta, CGAffineTransformInvert(FBScreenAxes(self.tapOrientation)));
    position.screenPoint = [NSValue valueWithCGPoint:screen];
    position.orientation = self.tapOrientation;
    return position;
  }
  [[[FBErrorBuilder builder] withDescription:@"The interface kept rotating while resolving the tap origin"]
    buildError:error];
  return nil;
}

- (nullable FBW3CTapPosition *)positionForTap:(FBW3CTap *)tap
                                    previous:(nullable FBW3CTapPosition *)previous
                                        base:(NSTimeInterval)base
                                  groupStart:(double)start
                                    playback:(id<FBW3CTapPlayback>)playback
                                       error:(NSError **)error
{
  FBW3CTapPosition *position = previous;
  for (FBPointerMoveItem *move in tap.moves) {
    id origin = move.actionItem[FB_ACTION_ITEM_KEY_ORIGIN];
    if ([origin isEqual:FB_ORIGIN_TYPE_POINTER]) {
      position = [position positionByAddingOffset:FBMoveOffset(move.actionItem)];
    } else if ([origin isKindOfClass:XCUIElement.class]) {
      [playback waitUntil:base + FBMillisToSeconds(MIN(move.offset, start))];
      position = [self positionForElementMove:move error:error];
      if (!position) {
        return nil;
      }
    } else {
      position = [FBW3CTapPosition new];
      position.viewportOrigin = move;
      position.point = FBMoveOffset(move.actionItem);
    }
  }
  // Use the idle part of a gap for a missing window lookup. Dispatch
  // checks the cached orientation again before using the point.
  if (position.screenPoint || base + FBMillisToSeconds(start) <= playback.currentTime) {
    return position;
  }
  [self updateTapOrientation:self.application.interfaceOrientation];
  return [self resolveTapPosition:position error:error] ? position : nil;
}

- (nullable XCSynthesizedEventRecord *)tapRecordAtIndex:(NSUInteger)index
                                                 count:(NSUInteger)count
                                              deadline:(NSTimeInterval)deadline
                                              playback:(nullable id<FBW3CTapPlayback>)playback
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
        if (![self resolveTapPosition:tap.position error:error]) {
          return nil;
        }
        NSValue *position = tap.position.screenPoint;
        if (!position) {
          rotated = YES;
          break;
        }
        // Only ordinary XCTest paths need 1 ms between simultaneous
        // edges. A Recap stream preserves their order at equal offsets.
        double down = instantFallback ? 2 * (double)i : self.timeline.tickOffsets[tap.down].doubleValue - start;
        double up = instantFallback ? down + 1 : self.timeline.tickOffsets[tap.up].doubleValue - start;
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
    if (!rotated && [playback waitUntil:deadline]) {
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
    double down = self.timeline.tickOffsets[first.down].doubleValue;
    double up = self.timeline.tickOffsets[first.up].doubleValue;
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

- (nullable FBW3CTouchStream *)playerForContinuousTaps
{
  return (self.joinedHoldSteps || [self canJoinViewportBatches]) ? self.touchStream : nil;
}

// Keep each batch's normal path validation, but use the original tick
// timestamps for playback. Summing rounded offsets can turn a zero gap
// into a negative delay at a batch boundary.
- (nullable XCSynthesizedEventRecord *)composeContinuousRecordForPlayer:(FBW3CTouchStream *)player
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
      double start = self.timeline.tickOffsets[self.tapGroups[index].firstObject.down].doubleValue;
      XCSynthesizedEventRecord *record = [self tapRecordAtIndex:index count:count deadline:0 playback:nil start:start
                                                   usingStream:YES error:NULL];
      NSArray<FBTouchStep *> *steps = self.touchSteps;
      if (!record || self.tapOrientation != orientation || steps.count != 2 * count) {
        return nil;
      }
      for (NSUInteger i = 0; i < count; i++) {
        FBW3CTap *first = self.tapGroups[index + i].firstObject;
        steps[2 * i].offset = FBMillisToSeconds(self.timeline.tickOffsets[first.down].doubleValue);
        steps[2 * i + 1].offset = FBMillisToSeconds(self.timeline.tickOffsets[first.up].doubleValue);
      }
      [timeline addObjectsFromArray:steps];
      index += count;
    }
  }
  return [player recordForSteps:timeline];
}

- (nullable XCSynthesizedEventRecord *)continuousRecordForPlayer:(FBW3CTouchStream *)player
{
  XCSynthesizedEventRecord *record = [self composeContinuousRecordForPlayer:player];
  return self.application.interfaceOrientation == self.tapOrientation ? record : nil;
}

- (BOOL)enumerateTapRecordsWithPlayback:(id<FBW3CTapPlayback>)playback error:(NSError **)error
{
  // synthesizeWithError: has already validated every input, including the
  // last element origin. Re-resolve later element moves after prior taps.
  NSMutableDictionary<NSString *, FBW3CTapPosition *> *positions = [NSMutableDictionary dictionary];
  NSTimeInterval base = playback.currentTime;
  NSUInteger index = 0;
  BOOL splitBatch = NO;
  while (index < self.tapGroups.count) {
    FBW3CTouchStream *player = self.touchStream;
    NSUInteger count = splitBatch ? 1 : [self tapGroupCountForRecordAtIndex:index usingStream:player != nil];
    BOOL batch = player && count > 1;
    // Keep speculative positions local until we have composed the stream.
    NSMutableDictionary *nextPositions = batch ? [NSMutableDictionary dictionary] : positions;
    double start = self.timeline.tickOffsets[self.tapGroups[index].firstObject.down].doubleValue;
    for (NSUInteger i = 0; i < count; i++) {
      for (FBW3CTap *tap in self.tapGroups[index + i]) {
        tap.position = [self positionForTap:tap
                                   previous:nextPositions[tap.source] ?: positions[tap.source]
                                       base:base
                                 groupStart:start
                                   playback:playback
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
                                                    playback:playback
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
    if (![playback dispatchTouchRecord:record stream:stream player:player error:error]) {
      return NO;
    }
    // The callback does not tell us when XCTest started injecting input.
    // Count the full idle gap from completion, just like a trailing pause.
    NSUInteger lift = FBLastLiftInGroup(self.tapGroups[index - 1]);
    base = playback.currentTime - FBMillisToSeconds(self.timeline.tickOffsets[lift].doubleValue);
  }
  return YES;
}

@end
#endif

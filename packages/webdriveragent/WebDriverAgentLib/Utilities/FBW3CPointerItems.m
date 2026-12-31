/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CPointerItems.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import "FBW3CActionsHelpers.h"
#import "FBErrorBuilder.h"
#import "FBLogger.h"
#import "FBMacros.h"
#import "FBMathUtils.h"
#import "FBGestureCoordinateContext.h"
#import "FBXCodeCompatibility.h"
#import "XCUIApplication+FBHelpers.h"
#import "XCUIDevice.h"
#import "XCUIElement+FBUtilities.h"
#import "XCUIElement.h"
#import "XCPointerEvent.h"
#import "XCUIScreen.h"

static NSString *const FB_ACTION_ITEM_KEY_PRESSURE = @"pressure";

@implementation FBW3CGestureItem

- (nullable instancetype)initWithActionItem:(NSDictionary<NSString *, id> *)actionItem
                                application:(XCUIApplication *)application
                               previousItem:(nullable FBW3CGestureItem *)previousItem
                          coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                     offset:(double)offset
                                      error:(NSError **)error
{
  self = [super init];
  if (self) {
    self.actionItem = actionItem;
    self.application = application;
    self.offset = offset;
    _previousItem = previousItem;
    _pointerLifted = [self isKindOfClass:FBPointerUpItem.class]
      || (previousItem.pointerLifted && ![self isKindOfClass:FBPointerDownItem.class]);
    _pointerPressed = [self isKindOfClass:FBPointerDownItem.class]
      || (previousItem.pointerPressed && ![self isKindOfClass:FBPointerUpItem.class]);
    _coordinateContext = coordinateContext;
    XCUICoordinate *position = [self positionWithError:error];
    // A pause may legally have no position yet (nil position, no error set)
    if (nil == position && error && nil != *error) {
      return nil;
    }
    self.atPosition = position;
  }
  return self;
}

- (CGPoint)screenPoint
{
  return self.atPosition.screenPoint;
}

- (nullable XCUICoordinate *)positionWithError:(NSError **)error
{
  if (nil == self.previousItem || nil == self.previousItem.atPosition) {
    NSString *errorDescription = [NSString stringWithFormat:@"The '%@' action item must be preceded by %@ item", self.actionItem, FB_ACTION_ITEM_TYPE_POINTER_MOVE];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:errorDescription] build];
    }
    return nil;
  }
  return self.previousItem.atPosition;
}

- (nullable XCUICoordinate *)hitpointWithElement:(nullable XCUIElement *)element
                                  positionOffset:(nullable NSValue *)positionOffset
                                           error:(NSError **)error
{
  if (self.coordinateContext.usesWindowCoordinates) {
    CGPoint point = nil == positionOffset ? CGPointZero : positionOffset.CGPointValue;
    CGVector offset = CGVectorMake(point.x, point.y);
    if (nil == element) {
      return [self.coordinateContext coordinateWithApplication:self.application offset:offset error:error];
    }
    if (element.elementType == XCUIElementTypeApplication) {
      XCUIElement *application = element;
      return [self.coordinateContext coordinateWithApplicationOrigin:application offset:offset error:error];
    }
    // Resolve display affinity before combining element and viewport origins.
    (void)element.frame;
    if (element.screen.displayID != self.coordinateContext.screen.displayID) {
      [[[FBErrorBuilder builder] withDescriptionFormat:
        @"The element origin is not on the selected display %lld", self.coordinateContext.screen.displayID] buildError:error];
      return nil;
    }
  }
  // Single-display viewport and application origins retain the legacy path.
  if (nil == element || nil == positionOffset) {
    return [super hitpointWithElement:element positionOffset:positionOffset error:error];
  }

  // An offset relative to the element is defined.
  if (CGRectIsEmpty(element.frame)) {
    [FBLogger log:self.application.fb_descriptionRepresentation];
    NSString *description = [NSString stringWithFormat:@"The element '%@' is not visible on the screen and thus is not interactable",
                             element.description];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  // W3C standard requires that relative element coordinates start at the center of the element's rectangle
  // TODO: Shall we throw an exception if hitPoint is out of the element frame?
  CGVector offset = CGVectorMake(positionOffset.CGPointValue.x, positionOffset.CGPointValue.y);
  return FBCoordinateWithAnchorOffset((XCUIElement *)element, CGVectorMake(0.5, 0.5), offset, error);
}

@end

@implementation FBPointerDownItem

- (nullable instancetype)initWithActionItem:(NSDictionary<NSString *, id> *)actionItem
                                application:(XCUIApplication *)application
                               previousItem:(nullable FBW3CGestureItem *)previousItem
                          coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                     offset:(double)offset
                                      error:(NSError **)error
{
  self = [super initWithActionItem:actionItem application:application previousItem:previousItem coordinateContext:coordinateContext offset:offset error:error];
  if (self) {
    id pressure = actionItem[FB_ACTION_ITEM_KEY_PRESSURE];
    _pressure = NSNull.null == pressure ? nil : pressure;
  }
  return self;
}

+ (NSString *)actionName
{
  return FB_ACTION_ITEM_TYPE_POINTER_DOWN;
}

// Some clients, like selenium-webdriver, always send a pressure of zero.
// It ends a force press only if the pointer is already pressed.
- (BOOL)isForcePress
{
  return nil != self.pressure
    && (self.pressure.doubleValue > 0 || self.previousItem.pointerPressed);
}

- (NSArray<XCPointerEventPath *> *)addToEventPath:(XCPointerEventPath *)eventPath
                                         allItems:(NSArray *)allItems
                                 currentItemIndex:(NSUInteger)currentItemIndex
                                            error:(NSError **)error
{
  if (self.isForcePress && nil != eventPath && currentItemIndex >= 1) {
    NSInteger previousIndex = (NSInteger)currentItemIndex - 1;
    while (previousIndex >= 0 && [allItems[previousIndex] isKindOfClass:FBPointerPauseItem.class]
           && fabs(((FBW3CGestureItem *)allItems[previousIndex]).offset - self.offset) < DBL_EPSILON) {
      previousIndex--;
    }
    FBW3CGestureItem *precedingItem = previousIndex < 0 ? nil : allItems[previousIndex];
    // Only skip creating a new touch if the preceding pointerMove is the one that
    // implicitly opened this touch, i.e. nothing but (possibly zero-duration) pauses
    // came before it. Pauses never create an event path themselves.
    BOOL isPrecedingMoveTheFirstRealItem = YES;
    for (NSInteger index = previousIndex - 1; index >= 0; index--) {
      if (![[allItems objectAtIndex:index] isKindOfClass:FBPointerPauseItem.class]) {
        isPrecedingMoveTheFirstRealItem = NO;
        break;
      }
    }
    if ([precedingItem isKindOfClass:FBPointerMoveItem.class] && isPrecedingMoveTheFirstRealItem) {
      return @[];
    }
  }
  if (!self.isForcePress) {
    XCPointerEventPath *result = [[XCPointerEventPath alloc] initForTouchAtPoint:self.screenPoint
                                                                          offset:FBMillisToSeconds(self.offset)];
    return @[result];
  }

  if (nil == eventPath) {
    NSString *description = [NSString stringWithFormat:@"'%@' action with pressure must be preceeded with at least one '%@' action without this option", self.class.actionName, self.class.actionName];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }
  if (![XCUIDevice sharedDevice].supportsPressureInteraction) {
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:@"This device does not support force press interactions"] build];
    }
    return nil;
  }
  [eventPath pressDownWithPressure:self.pressure.doubleValue
                          atOffset:FBMillisToSeconds(self.offset)];
  return @[];
}

@end

@implementation FBPointerMoveItem

- (nullable XCUICoordinate *)positionWithError:(NSError **)error
{
  static NSArray<NSString *> *supportedOriginTypes;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    supportedOriginTypes = @[FB_ORIGIN_TYPE_POINTER, FB_ORIGIN_TYPE_VIEWPORT];
  });
  id origin = [self.actionItem objectForKey:FB_ACTION_ITEM_KEY_ORIGIN] ?: FB_ORIGIN_TYPE_VIEWPORT;
  BOOL isOriginAnElement = [origin isKindOfClass:XCUIElement.class] && [(XCUIElement *)origin exists];
  if (!isOriginAnElement && ![supportedOriginTypes containsObject:origin]) {
    NSString *description = [NSString stringWithFormat:@"Unsupported %@ type '%@' is set for '%@' action item. Supported origin types: %@ or an element instance", FB_ACTION_ITEM_KEY_ORIGIN, origin, self.actionItem, supportedOriginTypes];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  XCUIElement *element = isOriginAnElement ? (XCUIElement *)origin : nil;
  NSNumber *x = [self.actionItem objectForKey:FB_ACTION_ITEM_KEY_X];
  NSNumber *y = [self.actionItem objectForKey:FB_ACTION_ITEM_KEY_Y];
  if ((nil != x && nil == y) || (nil != y && nil == x) ||
      ([origin isKindOfClass:NSString.class] && [origin isEqualToString:FB_ORIGIN_TYPE_VIEWPORT] && (nil == x || nil == y))) {
    NSString *errorDescription = [NSString stringWithFormat:@"Both 'x' and 'y' options should be set for '%@' action item", self.actionItem];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:errorDescription] build];
    }
    return nil;
  }

  if (nil != element) {
    if (nil == x && nil == y) {
      return [self hitpointWithElement:element positionOffset:nil error:error];
    }
    return [self hitpointWithElement:element positionOffset:[NSValue valueWithCGPoint:CGPointMake(x.doubleValue, y.doubleValue)] error:error];
  }

  if ([origin isKindOfClass:NSString.class] && [origin isEqualToString:FB_ORIGIN_TYPE_VIEWPORT]) {
    return [self hitpointWithElement:nil positionOffset:[NSValue valueWithCGPoint:CGPointMake(x.doubleValue, y.doubleValue)] error:error];
  }

  // origin == FB_ORIGIN_TYPE_POINTER
  if (nil == self.previousItem || nil == self.previousItem.atPosition) {
    NSString *errorDescription = [NSString stringWithFormat:@"There is no previous item for '%@' action item, however %@ is set to '%@'", self.actionItem, FB_ACTION_ITEM_KEY_ORIGIN, FB_ORIGIN_TYPE_POINTER];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:errorDescription] build];
    }
    return nil;
  }
  XCUICoordinate *recentPosition = self.previousItem.atPosition;
  CGVector offsetRelativeToRecentPosition = (nil == x && nil == y) ? CGVectorMake(0, 0) : CGVectorMake(x.doubleValue, y.doubleValue);
  // Pointer-relative moves keep the coordinate space of their preceding position.
  return [recentPosition coordinateWithOffset:offsetRelativeToRecentPosition];
}

+ (NSString *)actionName
{
  return FB_ACTION_ITEM_TYPE_POINTER_MOVE;
}

// A force press cannot start a touch, so the move must do it
- (BOOL)isFollowedByRegularPointerDownInItems:(NSArray *)allItems
                             currentItemIndex:(NSUInteger)currentItemIndex
{
  for (NSUInteger index = currentItemIndex + 1; index < allItems.count; index++) {
    FBW3CGestureItem *item = allItems[index];
    if ([item isKindOfClass:FBPointerDownItem.class]) {
      return !((FBPointerDownItem *)item).isForcePress;
    }
    if ([item isKindOfClass:FBPointerUpItem.class]) {
      return NO;
    }
  }
  return NO;
}

- (NSArray<XCPointerEventPath *> *)addToEventPath:(XCPointerEventPath *)eventPath
                                         allItems:(NSArray *)allItems
                                 currentItemIndex:(NSUInteger)currentItemIndex
                                            error:(NSError **)error
{
  if (nil == eventPath) {
    // An earlier move that has not opened the touch has already found the pointerDown
    if (nil != self.previousItem.atPosition
        || [self isFollowedByRegularPointerDownInItems:allItems
                                      currentItemIndex:currentItemIndex]) {
      return @[];
    }
    return @[[[XCPointerEventPath alloc] initForTouchAtPoint:self.screenPoint
                                                      offset:FBMillisToSeconds(self.offset + self.duration)]];
  }
  // Between contacts a move only updates the position and time for the next
  // down. Appending it to the lifted XCTest path can cause an extra tap.
  if (self.pointerLifted) {
    return @[];
  }
  // Pin the previous position through idle time. Otherwise XCTest interpolates
  // the next move across the preceding pause. Leave distinct timestamps for an
  // instantaneous move at the end of a hold, without extending the tick.
  double start = self.offset;
  if (start > 0 && self.duration < DBL_EPSILON && self.tickDuration < DBL_EPSILON) {
    start -= 1;
  }
  if (FBMillisToSeconds(start) > eventPath.maximumOffset) {
    [eventPath moveToPoint:self.previousItem.screenPoint atOffset:FBMillisToSeconds(start)];
  }
  CGPoint target = self.screenPoint;
  [eventPath moveToPoint:target atOffset:FBMillisToSeconds(self.offset + self.duration)];
  if (self.duration < self.tickDuration) {
    // An up at the end of the tick can stretch an earlier move across the
    // whole tick. Repeat the destination to hold it. When down and move
    // coincide, pin it again 1 ms later so XCTest keeps the instant move.
    double hold = self.duration < DBL_EPSILON ? 1 : self.tickDuration;
    [eventPath moveToPoint:target atOffset:FBMillisToSeconds(self.offset + hold)];
  }
  return @[];
}

@end

@implementation FBPointerPauseItem

+ (NSString *)actionName
{
  return FB_ACTION_ITEM_TYPE_PAUSE;
}

- (nullable XCUICoordinate *)positionWithError:(NSError **)error
{
  // A pause has no position of its own; proxy whatever real move preceded
  // it, or nil (not a fabricated point) if none has run yet
  return self.previousItem.atPosition;
}

- (NSArray<XCPointerEventPath *> *)addToEventPath:(XCPointerEventPath *)eventPath
                                         allItems:(NSArray *)allItems
                                 currentItemIndex:(NSUInteger)currentItemIndex
                                            error:(NSError **)error
{
  return @[];
}

@end

@implementation FBPointerUpItem

+ (NSString *)actionName
{
  return FB_ACTION_ITEM_TYPE_POINTER_UP;
}

- (NSArray<XCPointerEventPath *> *)addToEventPath:(XCPointerEventPath *)eventPath
                                         allItems:(NSArray *)allItems
                                 currentItemIndex:(NSUInteger)currentItemIndex
                                            error:(NSError **)error
{
  if (nil == eventPath) {
    NSString *description = [NSString stringWithFormat:@"Pointer Up must not be the first action in '%@'", self.actionItem];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  [eventPath liftUpAtOffset:FBMillisToSeconds(self.offset)];
  return @[];
}

@end

// XCTest can report successful playback without delivering any mouse events
// on a device that lacks pointer interaction.
static BOOL FBSupportsMouseInput(void)
{
  XCUIDevice *device = XCUIDevice.sharedDevice;
  return [device respondsToSelector:@selector(supportsPointerInteraction)] && device.supportsPointerInteraction
    && [XCPointerEventPath instancesRespondToSelector:@selector(initForMouseEventsAtLocation:)]
    && [XCPointerEventPath instancesRespondToSelector:@selector(moveMouseToPoint:atOffset:duration:)]
    && [XCPointerEventPath instancesRespondToSelector:@selector(dragWithButton:toPoint:atOffset:duration:)]
    && [XCPointerEventPath instancesRespondToSelector:@selector(pressButton:atOffset:clickCount:)]
    && [XCPointerEventPath instancesRespondToSelector:@selector(releaseButton:atOffset:clickCount:)];
}

// WebDriver numbers buttons in primary, middle, secondary order.
// XCTest starts at one and puts secondary before middle. Zero means no button.
static NSUInteger FBMouseButton(NSDictionary *action, NSError **error)
{
  switch ([action[@"button"] unsignedIntegerValue]) {
    case 0: return 1;
    case 1: return 3;
    case 2: return 2;
    default:
      FBUnsupportedAction(@"Mouse buttons must be primary (0), middle (1) or secondary (2)", error);
      return 0;
  }
}

// After a touch, XCTest can report success for a single hover while UIKit
// sees only the start and end points, or neither. Send intermediate points
// in the same path, with each short move ending at its scheduled time.
static void FBAppendMouseHover(XCPointerEventPath *path, CGPoint from, CGPoint to,
                               NSTimeInterval start, NSTimeInterval duration)
{
  // On iPad mini, denser paths stretched playback. Keep each move under
  // one 60 Hz frame and bound the path expansion even for very long ticks.
  const NSTimeInterval sampleDuration = 0.015;
  const NSUInteger samplesPerSecond = 30;
  const NSUInteger maxSamples = 60;
  NSUInteger count = (NSUInteger)MIN(maxSamples, floor(duration * samplesPerSecond));
  if (count < 2 || CGPointEqualToPoint(from, to)) {
    [path moveMouseToPoint:to atOffset:start duration:duration];
    return;
  }
  for (NSUInteger i = 1; i <= count; i++) {
    double fraction = (double)i / (double)count;
    CGPoint point = CGPointMake((1 - fraction) * from.x + fraction * to.x,
                                (1 - fraction) * from.y + fraction * to.y);
    NSTimeInterval end = start + fraction * duration;
    [path moveMouseToPoint:point atOffset:end - sampleDuration duration:sampleDuration];
  }
}

typedef struct {
  NSUInteger button;
  CGPoint position;
  NSTimeInterval end;
} FBMouseState;

static void FBAppendMouseMove(XCPointerEventPath *path, FBW3CGestureItem *item, FBMouseState *mouse)
{
  const NSTimeInterval minimumDuration = 0.002;
  NSTimeInterval start = MAX(mouse->end, FBMillisToSeconds(item.offset));
  NSTimeInterval duration = MAX(minimumDuration, FBMillisToSeconds(item.duration));
  CGPoint target = item.screenPoint;
  if (mouse->button) {
    // XCTest can wait a full drag duration when a press or drag shares the
    // next drag's start time. Separate them without moving the planned end.
    NSTimeInterval end = FBMillisToSeconds(item.offset + item.duration);
    start = MAX(start, mouse->end + 0.001);
    duration = MAX(minimumDuration, end - start);
    [path dragWithButton:mouse->button toPoint:target atOffset:start duration:duration];
  } else if (item.previousItem.atPosition) {
    FBAppendMouseHover(path, mouse->position, target, start, duration);
  } else {
    // The initial move establishes the position in the selected display.
    [path moveMouseToPoint:target atOffset:start duration:duration];
  }
  mouse->position = target;
  mouse->end = start + duration;
}

@implementation FBW3CGestureItemsChain

- (nullable NSArray<XCPointerEventPath *> *)asMouseEventPathsWithError:(NSError **)error
{
  XCPointerEventPath *path = nil;
  FBMouseState mouse = {0};
  for (FBW3CGestureItem *item in self.items) {
    if ([item isKindOfClass:FBPointerPauseItem.class]) {
      continue;
    }
    if (!path) {
      if (FBSupportsMouseInput()) {
        path = [[XCPointerEventPath alloc] initForMouseEventsAtLocation:CGPointZero];
      }
      if (!path) {
        FBUnsupportedAction(@"This device or XCTest version does not support native mouse input", error);
        return nil;
      }
    }
    if ([item isKindOfClass:FBPointerMoveItem.class]) {
      FBAppendMouseMove(path, item, &mouse);
      continue;
    }

    NSUInteger button = FBMouseButton(item.actionItem, error);
    if (!button) {
      return nil;
    }
    NSTimeInterval offset = MAX(mouse.end, FBMillisToSeconds(item.offset));
    if ([item isKindOfClass:FBPointerDownItem.class]) {
      if (mouse.button == button) {
        continue;
      }
      if (mouse.button) {
        FBUnsupportedAction(@"Simultaneous mouse buttons are not supported", error);
        return nil;
      }
      [path pressButton:button atOffset:offset clickCount:1];
      mouse.button = button;
    } else if (mouse.button == button) {
      [path releaseButton:button atOffset:offset clickCount:1];
      mouse.button = 0;
    } else {
      continue;
    }
    mouse.end = offset;
  }
  if (mouse.button) {
    FBUnsupportedAction(@"Release the mouse button within the same actions request", error);
    return nil;
  }
  return path ? @[path] : @[];
}

- (void)addItem:(FBBaseActionItem *)item
{
  [self.items addObject:item];
}

@end

#endif

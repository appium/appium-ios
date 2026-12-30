/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CActionsSynthesizer.h"

#import <dlfcn.h>

#import "FBErrorBuilder.h"
#import "FBElementCache.h"
#import "FBConfiguration.h"
#import "FBLogger.h"
#import "FBRunLoopSpinner.h"
#import "XCTMessagingRole_ForcePressureSupportQuerying-Protocol.h"
#import "FBMacros.h"
#import "FBMathUtils.h"
#import "FBProtocolHelpers.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CActionsHelpers.h"
#import "FBXCodeCompatibility.h"
#import "FBXCTestDaemonsProxy.h"
#import "FBXCElementSnapshotWrapper+Helpers.h"
#import "XCUIApplication+FBHelpers.h"
#import "XCUIDevice.h"
#import "XCUIElement+FBCaching.h"
#import "XCUIElement+FBIsVisible.h"
#import "XCUIElement+FBUtilities.h"
#import "XCUIElement.h"
#import "XCSynthesizedEventRecord.h"
#import "XCPointerEventPath.h"
#import "XCPointerEvent.h"
#import "XCUIScreen.h"


static NSString *const FB_KEY_TYPE = @"type";
static NSString *const FB_ACTION_TYPE_POINTER = @"pointer";
static NSString *const FB_ACTION_TYPE_KEY = @"key";
static NSString *const FB_ACTION_TYPE_NONE = @"none";

static NSString *const FB_PARAMETERS_KEY_POINTER_TYPE = @"pointerType";
static NSString *const FB_POINTER_TYPE_MOUSE = @"mouse";
static NSString *const FB_POINTER_TYPE_PEN = @"pen";
static NSString *const FB_POINTER_TYPE_TOUCH = @"touch";

static NSString *const FB_ACTION_ITEM_KEY_ORIGIN = @"origin";
static NSString *const FB_ORIGIN_TYPE_VIEWPORT = @"viewport";
static NSString *const FB_ORIGIN_TYPE_POINTER = @"pointer";

static NSString *const FB_ACTION_ITEM_KEY_TYPE = @"type";
static NSString *const FB_ACTION_ITEM_TYPE_POINTER_MOVE = @"pointerMove";
static NSString *const FB_ACTION_ITEM_TYPE_POINTER_DOWN = @"pointerDown";
static NSString *const FB_ACTION_ITEM_TYPE_POINTER_UP = @"pointerUp";
static NSString *const FB_ACTION_ITEM_TYPE_POINTER_CANCEL = @"pointerCancel";
static NSString *const FB_ACTION_ITEM_TYPE_PAUSE = @"pause";
static NSString *const FB_ACTION_ITEM_TYPE_KEY_UP = @"keyUp";
static NSString *const FB_ACTION_ITEM_TYPE_KEY_DOWN = @"keyDown";

static NSString *const FB_ACTION_ITEM_KEY_X = @"x";
static NSString *const FB_ACTION_ITEM_KEY_Y = @"y";
static NSString *const FB_ACTION_ITEM_KEY_BUTTON = @"button";
static NSString *const FB_ACTION_ITEM_KEY_PRESSURE = @"pressure";

static NSString *const FB_KEY_ID = @"id";
static NSString *const FB_KEY_PARAMETERS = @"parameters";
static NSString *const FB_KEY_ACTIONS = @"actions";


#if !TARGET_OS_TV && !TARGET_OS_WATCH
@interface FBW3CGestureItem : FBBaseGestureItem

@property (nullable, readonly, nonatomic) FBW3CGestureItem *previousItem;
@property (readonly, nonatomic) CGPoint screenPoint;
@property (readonly, nonatomic) BOOL pointerLifted;
@property (readonly, nonatomic) BOOL pointerPressed;
@property (nonatomic) FBGestureCoordinateContext *coordinateContext;

@end

@interface FBPointerDownItem : FBW3CGestureItem
@property (nullable, readonly, nonatomic) NSNumber *pressure;
@property (readonly, nonatomic) BOOL isForcePress;
@end

@interface FBPointerMoveItem : FBW3CGestureItem
@property (nonatomic) double tickDuration;

@end

@interface FBPointerUpItem : FBW3CGestureItem

@end

@interface FBPointerPauseItem : FBW3CGestureItem

@end


@interface FBW3CKeyItem : FBBaseActionItem

@property (nullable, readonly, nonatomic) FBW3CKeyItem *previousItem;

@end

@interface FBKeyUpItem : FBW3CKeyItem

@property (readonly, nonatomic) NSString *value;

@end

@interface FBKeyDownItem : FBW3CKeyItem

@property (readonly, nonatomic) NSString *value;

@end

@interface FBKeyPauseItem : FBW3CKeyItem

@property (readonly, nonatomic) double duration;

@end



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

@implementation FBW3CKeyItem

- (nullable instancetype)initWithActionItem:(NSDictionary<NSString *, id> *)actionItem
                                application:(XCUIApplication *)application
                               previousItem:(nullable FBW3CKeyItem *)previousItem
                                     offset:(double)offset
                                      error:(NSError **)error
{
  self = [super init];
  if (self) {
    self.actionItem = actionItem;
    self.application = application;
    self.offset = offset;
    _previousItem = previousItem;
  }
  return self;
}

@end


@implementation FBKeyUpItem : FBW3CKeyItem

- (nullable instancetype)initWithActionItem:(NSDictionary<NSString *, id> *)actionItem
                                application:(XCUIApplication *)application
                               previousItem:(nullable FBW3CKeyItem *)previousItem
                                     offset:(double)offset
                                      error:(NSError **)error
{
  self = [super initWithActionItem:actionItem
                       application:application
                      previousItem:previousItem
                            offset:offset
                             error:error];
  if (self) {
    NSString *value = FBRequireValue(actionItem, error);
    if (nil == value) {
      return nil;
    }
    _value = value;
  }
  return self;
}

+ (NSString *)actionName
{
  return FB_ACTION_ITEM_TYPE_KEY_UP;
}

- (BOOL)hasDownPairInItems:(NSArray *)allItems
          currentItemIndex:(NSUInteger)currentItemIndex
{
  NSInteger balance = 1;
  for (NSInteger index = currentItemIndex - 1; index >= 0; index--) {
    FBW3CKeyItem *item = [allItems objectAtIndex:index];
    BOOL isKeyDown = [item isKindOfClass:FBKeyDownItem.class];
    BOOL isKeyUp = !isKeyDown && [item isKindOfClass:FBKeyUpItem.class];
    if (!isKeyUp && !isKeyDown) {
      // The key can stay pressed across ticks, including a shared pause.
      continue;
    }

    NSString *value = [item performSelector:@selector(value)];
    if (isKeyDown && [value isEqualToString:self.value]) {
      balance--;
    }
    if (isKeyUp && [value isEqualToString:self.value]) {
      balance++;
    }
  }
  return 0 == balance;
}

- (NSString *)collectTextWithItems:(NSArray *)allItems
                  currentItemIndex:(NSUInteger)currentItemIndex
{
  NSMutableArray *result = [NSMutableArray array];
  for (NSInteger index = currentItemIndex; index >= 0; index--) {
    FBW3CKeyItem *item = [allItems objectAtIndex:index];
    if (item.offset < self.offset) {
      break;
    }
    if ([item isKindOfClass:FBKeyUpItem.class]) {
      [result addObject:FBMapIfSpecialCharacter(((FBKeyUpItem *)item).value)];
    }
  }
  return [result.reverseObjectEnumerator.allObjects componentsJoinedByString:@""];
}

- (NSArray<XCPointerEventPath *> *)addToEventPath:(XCPointerEventPath *)eventPath
                                         allItems:(NSArray *)allItems
                                 currentItemIndex:(NSUInteger)currentItemIndex
                                            error:(NSError **)error
{
  if (![self hasDownPairInItems:allItems currentItemIndex:currentItemIndex]) {
    NSString *description = [NSString stringWithFormat:@"Key Up action '%@' is not balanced with a preceding Key Down one in '%@'", self.value, self.actionItem];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  // XCTest types a group at its last keyUp. Only combine releases at the
  // same offset, since another source can advance time on any keyboard tick.
  for (NSUInteger index = currentItemIndex + 1; index < allItems.count; index++) {
    FBW3CKeyItem *next = allItems[index];
    if (next.offset > self.offset) {
      break;
    }
    if ([next isKindOfClass:FBKeyUpItem.class]) {
      return @[];
    }
  }

  NSString *text = [self collectTextWithItems:allItems currentItemIndex:currentItemIndex];
  NSTimeInterval offset = FBMillisToSeconds(self.offset);
  XCPointerEventPath *resultPath = [[XCPointerEventPath alloc] initForTextInput];
  [resultPath typeText:text
              atOffset:offset
           typingSpeed:FBConfiguration.sharedInstance.maxTypingFrequency
          shouldRedact:YES];
  return @[resultPath];
}

@end

@implementation FBKeyDownItem : FBW3CKeyItem

- (nullable instancetype)initWithActionItem:(NSDictionary<NSString *, id> *)actionItem
                                application:(XCUIApplication *)application
                               previousItem:(nullable FBW3CKeyItem *)previousItem
                                     offset:(double)offset
                                      error:(NSError **)error
{
  self = [super initWithActionItem:actionItem
                       application:application
                      previousItem:previousItem
                            offset:offset
                             error:error];
  if (self) {
    NSString *value = FBRequireValue(actionItem, error);
    if (nil == value) {
      return nil;
    }
    _value = value;
  }
  return self;
}

+ (NSString *)actionName
{
  return FB_ACTION_ITEM_TYPE_KEY_DOWN;
}

- (BOOL)hasUpPairInItems:(NSArray *)allItems
        currentItemIndex:(NSUInteger)currentItemIndex
{
  NSInteger balance = 1;
  for (NSUInteger index = currentItemIndex + 1; index < allItems.count; index++) {
    FBW3CKeyItem *item = [allItems objectAtIndex:index];
    BOOL isKeyDown = [item isKindOfClass:FBKeyDownItem.class];
    BOOL isKeyUp = !isKeyDown && [item isKindOfClass:FBKeyUpItem.class];
    if (!isKeyUp && !isKeyDown) {
      // The key can stay pressed across ticks, including a shared pause.
      continue;
    }

    NSString *value = [item performSelector:@selector(value)];
    if (isKeyUp && [value isEqualToString:self.value]) {
      balance--;
    }
    if (isKeyDown && [value isEqualToString:self.value]) {
      balance++;
    }
  }
  return 0 == balance;
}

- (NSArray<XCPointerEventPath *> *)addToEventPath:(XCPointerEventPath *)eventPath
                                         allItems:(NSArray *)allItems
                                 currentItemIndex:(NSUInteger)currentItemIndex
                                            error:(NSError **)error
{
  if (![self hasUpPairInItems:allItems currentItemIndex:currentItemIndex]) {
    NSString *description = [NSString stringWithFormat:@"Key Down action '%@' must have a closing Key Up successor in '%@'", self.value, self.actionItem];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  return @[];
}

@end

@implementation FBKeyPauseItem

- (nullable instancetype)initWithActionItem:(NSDictionary<NSString *, id> *)actionItem
                                application:(XCUIApplication *)application
                               previousItem:(nullable FBW3CKeyItem *)previousItem
                                     offset:(double)offset
                                      error:(NSError **)error
{
  self = [super initWithActionItem:actionItem
                       application:application
                      previousItem:previousItem
                            offset:offset
                             error:error];
  if (self) {
    NSNumber *duration = FBOptDuration(actionItem, @0, error);
    if (nil == duration) {
      return nil;
    }
    _duration = [duration doubleValue];
  }
  return self;
}

+ (NSString *)actionName
{
  return FB_ACTION_ITEM_TYPE_PAUSE;
}

- (NSArray<XCPointerEventPath *> *)addToEventPath:(XCPointerEventPath *)eventPath
                                         allItems:(NSArray *)allItems
                                 currentItemIndex:(NSUInteger)currentItemIndex
                                            error:(NSError **)error
{
  return @[];
}

@end


@interface FBW3CGestureItemsChain : FBBaseActionItemsChain

@end

@implementation FBW3CGestureItemsChain

- (void)addItem:(FBBaseActionItem *)item
{
  [self.items addObject:item];
}

@end


@interface FBW3CKeyItemsChain : FBBaseActionItemsChain

@end

@implementation FBW3CKeyItemsChain

- (void)addItem:(FBBaseActionItem *)item
{
  if ([item isKindOfClass:FBKeyPauseItem.class]) {
    self.durationOffset += ((FBKeyPauseItem *)item).duration;
  }
  [self.items addObject:item];
}

@end


@implementation FBKeyAction

@end


@interface FBKeyActionStep : NSObject

/*! The record to perform. A delay is performed instead if the record is nil */
@property (nullable, nonatomic) XCSynthesizedEventRecord *record;
/*! The delay in seconds */
@property (nonatomic) NSTimeInterval delay;
@property (nonatomic) BOOL beginsPersistentState;
@property (nonatomic) BOOL endsPersistentState;

@end

@implementation FBKeyActionStep

@end


// The flags of the pressed modifier keys (the NULL key has no flags)
static NSUInteger FBHeldModifierFlags(NSSet<NSString *> *pressedKeys)
{
  NSUInteger result = 0;
  for (NSString *key in pressedKeys) {
    result |= [FBToMetaModifier(key) unsignedIntegerValue];
  }
  return result;
}

// XCUIKeyModifierShift
#define FBKeyModifierShift 2
#define MAX_ACTIONS_PAUSES_MS 300000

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
  if (nil == self.viewportOrigin) {
    return [NSValue valueWithCGPoint:self.point];
  }
  if ([self needsLookupForOrientation:orientation]) {
    XCUICoordinate *coordinate = [self.viewportOrigin hitpointWithElement:nil
                                                          positionOffset:[NSValue valueWithCGPoint:self.point]
                                                                   error:error];
    if (nil == coordinate) {
      return nil;
    }
    self.screenPoint = [NSValue valueWithCGPoint:coordinate.screenPoint];
    self.orientation = orientation;
  }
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

// Only split ordinary taps. Keep drags, force presses, implicit touches and
// incomplete sequences on the original XCTest path.
static BOOL FBCollectTaps(NSArray<FBW3CGestureItem *> *items, NSString *source, NSMutableArray<FBW3CTap *> *taps)
{
  FBW3CTap *tap = nil;
  NSMutableArray *moves = [NSMutableArray array];
  for (NSUInteger i = 0; i < items.count; i++) {
    FBW3CGestureItem *item = items[i];
    if ([item isKindOfClass:FBPointerMoveItem.class]) {
      if (nil != tap) {
        return NO;
      }
      [moves addObject:item];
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
  return nil == tap && moves.count == 0;
}

static NSArray<NSArray<FBW3CTap *> *> *FBGroupTaps(NSArray<FBW3CTap *> *taps)
{
  if (taps.count < 2) {
    return @[];
  }
  NSArray *ordered = [taps sortedArrayWithOptions:NSSortStable usingComparator:^NSComparisonResult(FBW3CTap *a, FBW3CTap *b) {
    return [@(a.down) compare:@(b.down)];
  }];
  NSMutableArray *groups = [NSMutableArray array];
  NSMutableArray *group = nil;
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

// Keep the original paths for validation, timing and older runtimes.
// Return the chronological paths only for a supported two-finger hold.
static NSArray<XCPointerEventPath *> *FBAddEventPaths(XCSynthesizedEventRecord *record,
                                                       NSArray<XCPointerEventPath *> *paths,
                                                       NSArray<FBW3CTap *> *taps)
{
  NSArray<XCPointerEventPath *> *hold = nil;
  // For stationary contacts starting together, XCTest can move a held
  // finger into a released finger's slot. On iOS 26 and 27 the stable
  // release order is path 2, then 1, then 3 (when present). Keep equal
  // lifts in source order. Do not extrapolate to larger groups or drags.
  BOOL stationary = paths.count == taps.count && paths.count >= 2;
  if (stationary && paths.count <= 3 && taps[0].down == taps[1].down && taps[0].down == taps.lastObject.down) {
    NSMutableArray<XCPointerEventPath *> *ordered = paths.mutableCopy;
    [ordered sortWithOptions:NSSortStable usingComparator:^NSComparisonResult(XCPointerEventPath *a, XCPointerEventPath *b) {
      return [@(a.maximumOffset) compare:@(b.maximumOffset)];
    }];
    if (ordered[0].maximumOffset < ordered[1].maximumOffset) {
      [ordered exchangeObjectAtIndex:0 withObjectAtIndex:1];
    }
    paths = ordered;
  } else if (stationary && paths.count <= 11) {
    BOOL hasInstantTap = NO;
    hold = FBPathsForPressesDuringHold(paths, taps, &hasInstantTap);
    // With separate paths XCTest keeps the held touch in slot 1 for
    // one later press and slot 3 for several. Do not reorder instant
    // taps on this fallback path, which can send a touch to (0, 0).
    if (hold && !hasInstantTap) {
      paths = hold;
      if (hold.count > 2) {
        NSMutableArray *ordered = hold.mutableCopy;
        [ordered removeObjectAtIndex:0];
        [ordered insertObject:hold[0] atIndex:2];
        paths = ordered;
      }
    }
  }
  for (XCPointerEventPath *path in paths) {
    [record addPointerEventPath:path];
  }
  return hold;
}

// Compose a single timeline for XCTest. With separate paths, XCTest can
// briefly press and release a later finger before its scheduled down.
// https://github.com/appium/appium-ios/pull/360#issuecomment-8133404667
@protocol FBTouchStream <NSObject>
+ (instancetype)eventStreamWithEventActions:(void (^)(id<FBTouchStream>))actions;
- (CGSize)screenSize;
- (void)advanceTime:(NSTimeInterval)duration;
- (void)touchDown:(CGPoint)point;
- (void)liftUp:(CGPoint)point;
- (void)moveToPoints:(CGPoint *)points touchCount:(NSUInteger)count duration:(NSTimeInterval)duration;
- (void)touchDownAtPoints:(CGPoint *)points touchCount:(NSUInteger)count;
- (void)liftUpAtPoints:(CGPoint *)points touchCount:(NSUInteger)count;
- (void)liftUpActivePointsByIndex:(NSArray<NSNumber *> *)indexes;
- (NSArray *)events;
- (NSData *)dataRepresentation;
@end

static Class<FBTouchStream> FBTouchStreamClass(void)
{
  if (@available(iOS 17.0, *)) {
    static Class stream;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
      // NSBundle can miss the executable on the iOS 27.0 simulator.
      dlopen("/System/Library/PrivateFrameworks/Recap.framework/Recap", RTLD_LAZY);
      Class cls = NSClassFromString(@"RCPSyntheticEventStream");
      if ([cls respondsToSelector:@selector(eventStreamWithEventActions:)]
          && [cls instancesRespondToSelector:@selector(screenSize)]
          && [cls instancesRespondToSelector:@selector(advanceTime:)]
          && [cls instancesRespondToSelector:@selector(touchDown:)]
          && [cls instancesRespondToSelector:@selector(liftUp:)]
          && [cls instancesRespondToSelector:@selector(dataRepresentation)]
          && [XCSynthesizedEventRecord instancesRespondToSelector:@selector(initWithName:displayID:interfaceOrientation:)]
          && [XCPointerEventPath instancesRespondToSelector:@selector(initForEventStream:frame:speed:)]) {
        stream = cls;
      }
    });
    return stream;
  }
  return Nil;
}

static XCSynthesizedEventRecord *FBTouchStreamRecord(XCUIScreen *screen,
                                                     void (^compose)(id<FBTouchStream>, CGAffineTransform),
                                                     BOOL (^prepare)(id<FBTouchStream>))
{
  Class<FBTouchStream> cls = FBTouchStreamClass();
  if (!cls) {
    return nil;
  }
  // XCUICoordinate.screenPoint already uses portrait screen coordinates.
  // The stream can still report the cover size on an open Duo. Normalize
  // against the selected panel, then play in its full portrait frame.
  CGSize pixels = screen.bounds.size;
  CGFloat scale = screen.scale;
  if (scale <= 0 || pixels.width <= 0 || pixels.height <= 0) {
    return nil;
  }
  CGSize target = CGSizeMake(MIN(pixels.width, pixels.height) / scale, MAX(pixels.width, pixels.height) / scale);
  __block BOOL composed = NO;
  id<FBTouchStream> stream = [cls eventStreamWithEventActions:^(id<FBTouchStream> composer) {
    CGSize size = composer.screenSize;
    if (size.width <= 0 || size.height <= 0) {
      return;
    }
    CGAffineTransform transform = CGAffineTransformMakeScale(size.width / target.width, size.height / target.height);
    compose(composer, transform);
    composed = YES;
  }];
  if (!composed || (prepare && !prepare(stream))) {
    return nil;
  }
  NSData *data = stream.dataRepresentation;
  if (data.length == 0) {
    return nil;
  }
  XCPointerEventPath *path = [[XCPointerEventPath alloc] initForEventStream:data
                                                                    frame:(CGRect){CGPointZero, target}
                                                                    speed:1];
  if (!path) {
    return nil;
  }
  XCSynthesizedEventRecord *result = [[XCSynthesizedEventRecord alloc] initWithName:@"W3C touch stream"
                                                                         displayID:(unsigned long long)screen.displayID
                                                              interfaceOrientation:UIInterfaceOrientationPortrait];
  [result addPointerEventPath:path];
  return result;
}

static XCSynthesizedEventRecord *FBRecordForHold(NSArray<XCPointerEventPath *> *paths, XCUIScreen *screen)
{
  if (paths.firstObject.maximumOffset > FBMillisToSeconds(MAX_ACTIONS_PAUSES_MS)) {
    return nil;
  }
  return FBTouchStreamRecord(screen, ^(id<FBTouchStream> composer, CGAffineTransform transform) {
    XCPointerEvent *start = paths.firstObject.pointerEvents.firstObject;
    CGPoint held = CGPointApplyAffineTransform(start.coordinate, transform);
    [composer advanceTime:start.offset];
    [composer touchDown:held];
    NSTimeInterval previous = start.offset;
    for (NSUInteger i = 1; i < paths.count; i++) {
      XCPointerEvent *down = paths[i].pointerEvents.firstObject;
      CGPoint point = CGPointApplyAffineTransform(down.coordinate, transform);
      [composer advanceTime:down.offset - previous];
      [composer touchDown:point];
      [composer advanceTime:paths[i].maximumOffset - down.offset];
      [composer liftUp:point];
      previous = paths[i].maximumOffset;
    }
    [composer advanceTime:paths.firstObject.maximumOffset - previous];
    [composer liftUp:held];
  }, nil);
}

// Keep ticks separate even if a pause is zero. Within a tick XCTest
// needs all simultaneous presses (or lifts) in one Recap event.
enum { FBMaxStreamFingers = 5 };
static const double FBMaxTapGapMs = 1000;
static const double FBMaxTapHoldMs = 2000;
static const double FBMaxTapStreamMs = 5000;

@interface FBTouchStep : NSObject
@property (nonatomic) BOOL lift;
@property (nonatomic) NSTimeInterval offset;
@property (nonatomic) NSMutableArray<NSValue *> *points;
@property (nonatomic, nullable) NSIndexSet *liftIndexes;
@end

@implementation FBTouchStep
@end

// The indexed lift API compacts the active array. The next event reuses
// the vacated digitizer IDs, even for fingers that have never lifted.
// Keep a map from Recap slots to the original IDs until the last lift.
static NSArray<FBTouchStep *> *FBIndexedTouchSteps(NSArray<FBTouchStep *> *steps)
{
  NSMutableArray<NSValue *> *active = [NSMutableArray array];
  BOOL releasing = NO;
  NSTimeInterval previous = 0;
  for (FBTouchStep *step in steps) {
    if (step.offset < previous || step.offset > FBMillisToSeconds(FBMaxTapStreamMs)) {
      return nil;
    }
    previous = step.offset;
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

@protocol FBRecapEvent <NSObject>
- (CFTypeRef)hidEvent;
@end

// Only touch the local recording before serialization. Keep the ordinary
// XCTest paths if either framework reports an unfamiliar event layout.
static BOOL FBPreserveTouchIDs(id<FBTouchStream> stream, NSArray<FBTouchStep *> *steps)
{
  enum {
    FBDigitizer = 11,
    FBDigitizerIndex = (FBDigitizer << 16) + 5,
    FBDigitizerIdentity = (FBDigitizer << 16) + 6,
    FBDigitizerTouch = (FBDigitizer << 16) + 9,
  };
  static CFArrayRef (*children)(CFTypeRef);
  static uint32_t (*eventType)(CFTypeRef);
  static CFIndex (*getValue)(CFTypeRef, uint32_t);
  static void (*setValue)(CFTypeRef, uint32_t, CFIndex);
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    children = (CFArrayRef (*)(CFTypeRef))dlsym(RTLD_DEFAULT, "IOHIDEventGetChildren");
    eventType = (uint32_t (*)(CFTypeRef))dlsym(RTLD_DEFAULT, "IOHIDEventGetType");
    getValue = (CFIndex (*)(CFTypeRef, uint32_t))dlsym(RTLD_DEFAULT, "IOHIDEventGetIntegerValue");
    setValue = (void (*)(CFTypeRef, uint32_t, CFIndex))dlsym(RTLD_DEFAULT, "IOHIDEventSetIntegerValue");
  });
  if (!children || !eventType || !getValue || !setValue || ![stream respondsToSelector:@selector(events)]) {
    return NO;
  }
  NSArray *events = stream.events;
  if (events.count != steps.count) {
    return NO;
  }
  NSMutableArray<NSNumber *> *slots = [NSMutableArray array];
  NSMutableArray<NSNumber *> *active = [NSMutableArray array];
  for (NSUInteger i = 0; i < steps.count; i++) {
    FBTouchStep *step = steps[i];
    id<FBRecapEvent> event = events[i];
    CFTypeRef parent = [event respondsToSelector:@selector(hidEvent)] ? event.hidEvent : NULL;
    CFArrayRef points = parent && eventType(parent) == FBDigitizer ? children(parent) : NULL;
    NSUInteger count = active.count + (step.lift ? 0 : step.points.count);
    if (!points || (step.lift && step.liftIndexes.count != step.points.count)
        || CFArrayGetCount(points) != (CFIndex)count) {
      return NO;
    }
    for (NSUInteger j = 0; j < count; j++) {
      CFTypeRef point = CFArrayGetValueAtIndex(points, (CFIndex)j);
      if (eventType(point) != FBDigitizer
          || getValue(point, FBDigitizerTouch) != ([step.liftIndexes containsIndex:j] ? 0 : 1)) {
        return NO;
      }
      CFIndex index = getValue(point, FBDigitizerIndex);
      if (index <= 0 || getValue(point, FBDigitizerIdentity) != index) {
        return NO;
      }
      if (j == slots.count) {
        // The fifth ID can wrap to 1. Learn each slot from its first press.
        if (step.lift || [slots containsObject:@(index)]) {
          return NO;
        }
        [slots addObject:@(index)];
        [active addObject:@(index)];
      } else if (slots[j].integerValue != index) {
        return NO;
      }
      CFIndex stable = active[j].integerValue;
      if (stable != index) {
        setValue(point, FBDigitizerIndex, stable);
        setValue(point, FBDigitizerIdentity, stable);
        if (getValue(point, FBDigitizerIndex) != stable || getValue(point, FBDigitizerIdentity) != stable) {
          return NO;
        }
      }
    }
    NSIndexSet *lifts = step.liftIndexes;
    if (lifts) {
      [active removeObjectsAtIndexes:lifts];
      if (active.count == 0) {
        // A new group can reuse slots only after the last finger lifts.
        [slots removeAllObjects];
      }
    }
  }
  return active.count == 0;
}

static NSArray<FBTouchStep *> *FBTouchSteps(NSArray<XCPointerEventPath *> *paths, NSArray<FBW3CTap *> *taps)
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
  NSArray *ticks = [steps.allKeys sortedArrayUsingSelector:@selector(compare:)];
  NSMutableArray<FBTouchStep *> *result = [NSMutableArray arrayWithCapacity:ticks.count];
  for (NSNumber *tick in ticks) {
    FBTouchStep *step = steps[tick];
    [result addObject:step];
  }
  NSMutableArray<NSValue *> *active = [NSMutableArray array];
  // Recap releases the last registered fingers, even if given other
  // coordinates. Walk backwards from the lifts to register simultaneous
  // presses longest first. Crossings need explicit indexes instead.
  NSTimeInterval next = FBMillisToSeconds(FBMaxTapStreamMs);
  for (FBTouchStep *step in result.reverseObjectEnumerator) {
    if (step.offset > next) {
      return nil;
    }
    next = step.offset;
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

static NSArray<FBTouchStep *> *FBOverlappingSteps(NSArray<XCPointerEventPath *> *paths, NSArray<FBW3CTap *> *taps)
{
  if (taps.count < 2 || taps.count > 10) {
    return nil;
  }
  NSMutableSet *sources = [NSMutableSet set];
  for (FBW3CTap *tap in taps) {
    [sources addObject:tap.source];
  }
  // The original two-finger planner already handles nested lifetimes.
  if (sources.count == 2 && taps.count == 2 && taps[0].down != taps[1].down && taps[0].up != taps[1].up) {
    return FBTouchSteps(paths, taps);
  }
  return sources.count >= 3 && sources.count <= FBMaxStreamFingers ? FBTouchSteps(paths, taps) : nil;
}

static XCSynthesizedEventRecord *FBRecordForTouchSteps(NSArray<FBTouchStep *> *steps, XCUIScreen *screen)
{
  Class cls = FBTouchStreamClass();
  if (!steps.count || ![cls instancesRespondToSelector:@selector(touchDownAtPoints:touchCount:)]
      || ![cls instancesRespondToSelector:@selector(liftUpAtPoints:touchCount:)]) {
    return nil;
  }
  BOOL (^prepare)(id<FBTouchStream>) = nil;
  if (steps.lastObject.liftIndexes) {
    if (![cls instancesRespondToSelector:@selector(liftUpActivePointsByIndex:)]) {
      return nil;
    }
    prepare = ^BOOL(id<FBTouchStream> stream) {
      return FBPreserveTouchIDs(stream, steps);
    };
  }
  return FBTouchStreamRecord(screen, ^(id<FBTouchStream> composer, CGAffineTransform transform) {
    NSTimeInterval previous = 0;
    FBTouchStep *last = nil;
    NSUInteger active = 0;
    for (FBTouchStep *step in steps) {
      NSUInteger count = step.points.count;
      CGPoint points[FBMaxStreamFingers];
      for (NSUInteger i = 0; i < count; i++) {
        points[i] = CGPointApplyAffineTransform(step.points[i].CGPointValue, transform);
      }
      NSTimeInterval delay = step.offset - previous;
      // A long silent interval can end a press early. Sample the same
      // positions just before lift, only for a fully synchronized hold.
      if (step.lift && !last.lift && active == count && delay > 0.25
          && [last.points isEqualToArray:step.points]
          && [composer respondsToSelector:@selector(moveToPoints:touchCount:duration:)]) {
        [composer advanceTime:delay - 0.03];
        [composer moveToPoints:points touchCount:count duration:0];
        delay = 0.03;
      }
      [composer advanceTime:delay];
      if (step.lift) {
        if (step.liftIndexes) {
          NSMutableArray *indexes = [NSMutableArray arrayWithCapacity:count];
          [step.liftIndexes enumerateIndexesUsingBlock:^(NSUInteger index, BOOL *stop) {
            [indexes addObject:@(index)];
          }];
          [composer liftUpActivePointsByIndex:indexes];
        } else {
          [composer liftUpAtPoints:points touchCount:count];
        }
        active -= count;
      } else {
        [composer touchDownAtPoints:points touchCount:count];
        active += count;
      }
      previous = step.offset;
      last = step;
    }
  }, prepare);
}

@interface FBW3CActionsSynthesizer ()
// Start of each tick in milliseconds plus the end of the last tick.
@property (nonatomic, copy) NSArray<NSNumber *> *tickOffsets;
@property (nonatomic, nullable) NSMutableArray<FBW3CTap *> *taps;
@property (nonatomic, copy) NSArray<NSArray<FBW3CTap *> *> *tapGroups;
@property (nonatomic) FBGestureCoordinateContext *tapContext;
@property (nonatomic) UIInterfaceOrientation tapOrientation;
@property (nonatomic, nullable) NSArray<XCPointerEventPath *> *holdPaths;
@property (nonatomic, nullable) NSArray<FBTouchStep *> *overlappingSteps;
@end

@implementation FBW3CActionsSynthesizer

// Walk the sources once, including shorter sequences and sources consisting only of pauses.
// Check timing and pressure before resolving origins or sending any event to XCTest.
static NSArray<NSNumber *> *FBTickOffsets(NSArray<NSDictionary *> *sources, NSError **error)
{
  NSMutableArray<NSNumber *> *durations = [NSMutableArray array];
  for (NSDictionary *source in sources) {
    BOOL isNone = [source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_NONE];
    NSArray *items = source[FB_KEY_ACTIONS];
    for (NSUInteger i = 0; i < items.count; i++) {
      NSDictionary *item = items[i];
      NSString *type = item[FB_ACTION_ITEM_KEY_TYPE];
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
      if (durations.count == i) {
        [durations addObject:@0];
      }
      if (isMove || isPause) {
        NSNumber *duration = FBOptDuration(item, @0, error);
        if (nil == duration) {
          return nil;
        }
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

- (NSTimeInterval)duration
{
  return FBMillisToSeconds(self.tickOffsets.lastObject.doubleValue);
}

- (NSArray<NSDictionary<NSString *, id> *> *)preprocessedActionItemsWith:(NSArray<NSDictionary<NSString *, id> *> *)actionItems
{
  NSMutableArray<NSDictionary<NSString *, id> *> *result = [NSMutableArray array];
  BOOL shouldCancelNextItem = NO;
  for (NSDictionary<NSString *, id> *actionItem in [actionItems reverseObjectEnumerator]) {
    // Preserve the tick indices of subsequent actions when dropping a cancelled pair.
    if (shouldCancelNextItem) {
      [result addObject:@{@"type": FB_ACTION_ITEM_TYPE_PAUSE, @"duration": @0}];
      shouldCancelNextItem = NO;
      continue;
    }
    NSString *actionItemType = [actionItem objectForKey:FB_ACTION_ITEM_KEY_TYPE];
    if ([actionItemType isEqual:FB_ACTION_ITEM_TYPE_POINTER_CANCEL]) {
      [result addObject:@{@"type": FB_ACTION_ITEM_TYPE_PAUSE, @"duration": @0}];
      shouldCancelNextItem = YES;
      continue;
    }
    
    if (nil == self.elementCache) {
      [result addObject:actionItem];
      continue;
    }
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
  return [[result reverseObjectEnumerator] allObjects];
}

- (nullable FBW3CKeyItemsChain *)keyItemsChainWithKeyAction:(NSDictionary<NSString *, id> *)actionDescription forActionId:(NSString *)actionId error:(NSError **)error
{
  static NSDictionary<NSString *, Class> *keyItemsMapping;
  static NSArray<NSString *> *supportedActionItemTypes;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    NSMutableDictionary<NSString *, Class> *itemsMapping = [NSMutableDictionary dictionary];
    for (Class cls in @[FBKeyDownItem.class,
                        FBKeyPauseItem.class,
                        FBKeyUpItem.class]) {
      [itemsMapping setObject:cls forKey:[cls actionName]];
    }
    keyItemsMapping = itemsMapping.copy;
    supportedActionItemTypes = @[FB_ACTION_ITEM_TYPE_PAUSE,
                                 FB_ACTION_ITEM_TYPE_KEY_UP,
                                 FB_ACTION_ITEM_TYPE_KEY_DOWN];
  });

  NSArray<NSDictionary<NSString *, id> *> *actionItems = [actionDescription objectForKey:FB_KEY_ACTIONS];
  if (nil == actionItems || 0 == actionItems.count) {
   NSString *description = [NSString stringWithFormat:@"It is mandatory to have at least one item defined for each action. Action with id '%@' contains none", actionId];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  FBW3CKeyItemsChain *chain = [[FBW3CKeyItemsChain alloc] init];
  NSArray<NSDictionary<NSString *, id> *> *processedItems = [self preprocessedActionItemsWith:actionItems];
  for (NSDictionary<NSString *, id> *actionItem in processedItems) {
    id actionItemType = [actionItem objectForKey:FB_ACTION_ITEM_KEY_TYPE];
    if (![actionItemType isKindOfClass:NSString.class]) {
      NSString *description = [NSString stringWithFormat:@"The %@ property is mandatory to set for '%@' action item", FB_ACTION_ITEM_KEY_TYPE, actionItem];
      if (error) {
        *error = [[FBErrorBuilder.builder withDescription:description] build];
      }
      return nil;
    }

    Class keyItemClass = [keyItemsMapping objectForKey:actionItemType];
    if (nil == keyItemClass) {
      NSString *description = [NSString stringWithFormat:@"'%@' action item type '%@' is not supported. Only the following action item types are supported: %@", actionId, actionItemType, supportedActionItemTypes];
      if (error) {
        *error = [[FBErrorBuilder.builder withDescription:description] build];
      }
      return nil;
    }

    // The modifier planner runs independently for a single keyboard.
    NSUInteger index = chain.items.count;
    double offset = self.tickOffsets ? self.tickOffsets[index].doubleValue : chain.durationOffset;
    FBW3CKeyItem *keyItem = [[keyItemClass alloc] initWithActionItem:actionItem
                                                         application:self.application
                                                        previousItem:[chain.items lastObject]
                                                              offset:offset
                                                               error:error];
    if (nil == keyItem) {
      return nil;
    }

    [chain addItem:keyItem];
  }

  return [self verifyKeyItemsInChain:chain forActionId:actionId error:error] ? chain : nil;
}

- (nullable NSArray<XCPointerEventPath *> *)eventPathsWithKeyAction:(NSDictionary<NSString *, id> *)actionDescription forActionId:(NSString *)actionId error:(NSError **)error
{
  FBW3CKeyItemsChain *chain = [self keyItemsChainWithKeyAction:actionDescription forActionId:actionId error:error];
  return nil == chain ? nil : [chain asEventPathsWithError:error];
}

- (nullable NSArray<XCPointerEventPath *> *)eventPathsWithGestureAction:(NSDictionary<NSString *, id> *)actionDescription
                                                         forActionId:(NSString *)actionId
                                                   coordinateContext:(FBGestureCoordinateContext *)coordinateContext
                                                               error:(NSError **)error
{
  static NSDictionary<NSString *, Class> *gestureItemsMapping;
  static NSArray<NSString *> *supportedActionItemTypes;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    NSMutableDictionary<NSString *, Class> *itemsMapping = [NSMutableDictionary dictionary];
    for (Class cls in @[FBPointerDownItem.class,
                        FBPointerMoveItem.class,
                        FBPointerPauseItem.class,
                        FBPointerUpItem.class]) {
      [itemsMapping setObject:cls forKey:[cls actionName]];
    }
    gestureItemsMapping = itemsMapping.copy;
    supportedActionItemTypes = @[FB_ACTION_ITEM_TYPE_PAUSE,
                                 FB_ACTION_ITEM_TYPE_POINTER_UP,
                                 FB_ACTION_ITEM_TYPE_POINTER_DOWN,
                                 FB_ACTION_ITEM_TYPE_POINTER_MOVE];
  });

  id parameters = [actionDescription objectForKey:FB_KEY_PARAMETERS];
  id pointerType = FB_POINTER_TYPE_MOUSE;
  if ([parameters isKindOfClass:NSDictionary.class]) {
    pointerType = [parameters objectForKey:FB_PARAMETERS_KEY_POINTER_TYPE] ?: FB_POINTER_TYPE_MOUSE;
  }
  if (![pointerType isKindOfClass:NSString.class] || ![pointerType isEqualToString:FB_POINTER_TYPE_TOUCH]) {
    NSString *description = [NSString stringWithFormat:@"Only pointer type '%@' is supported. '%@' is given instead for action with id '%@'", FB_POINTER_TYPE_TOUCH, pointerType, actionId];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  NSArray<NSDictionary<NSString *, id> *> *actionItems = [actionDescription objectForKey:FB_KEY_ACTIONS];
  if (nil == actionItems || 0 == actionItems.count) {
    NSString *description = [NSString stringWithFormat:@"It is mandatory to have at least one gesture item defined for each action. Action with id '%@' contains none", actionId];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }

  FBW3CGestureItemsChain *chain = [[FBW3CGestureItemsChain alloc] init];
  NSArray<NSDictionary<NSString *, id> *> *processedItems = [self preprocessedActionItemsWith:actionItems];
  for (NSDictionary<NSString *, id> *actionItem in processedItems) {
    id actionItemType = [actionItem objectForKey:FB_ACTION_ITEM_KEY_TYPE];
    if (![actionItemType isKindOfClass:NSString.class]) {
      NSString *description = [NSString stringWithFormat:@"The %@ property is mandatory to set for '%@' action item", FB_ACTION_ITEM_KEY_TYPE, actionItem];
      if (error) {
        *error = [[FBErrorBuilder.builder withDescription:description] build];
      }
      return nil;
    }

    Class gestureItemClass = [gestureItemsMapping objectForKey:actionItemType];
    if (nil == gestureItemClass) {
      NSString *description = [NSString stringWithFormat:@"'%@' action item type '%@' is not supported. Only the following action item types are supported: %@", actionId, actionItemType, supportedActionItemTypes];
      if (error) {
        *error = [[FBErrorBuilder.builder withDescription:description] build];
      }
      return nil;
    }

    NSUInteger index = chain.items.count;
    double start = self.tickOffsets[index].doubleValue;
    FBW3CGestureItem *gestureItem = [[gestureItemClass alloc] initWithActionItem:actionItem
                                                                   application:self.application
                                                                  previousItem:chain.items.lastObject
                                                             coordinateContext:coordinateContext
                                                                        offset:start
                                                                         error:error];
    if (nil == gestureItem) {
      return nil;
    }

    if ([actionItemType isEqual:FB_ACTION_ITEM_TYPE_POINTER_MOVE]) {
      // Only omission inherits the tick duration. An explicit zero stays instantaneous.
      NSNumber *duration = actionItem[@"duration"];
      FBPointerMoveItem *move = (FBPointerMoveItem *)gestureItem;
      move.tickDuration = self.tickOffsets[index + 1].doubleValue - start;
      move.duration = duration ? duration.doubleValue : move.tickDuration;
    }
    [chain addItem:gestureItem];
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

  // Keyboard state and touch paths must stay in the same record.
  self.taps = nil;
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
    // Selenium adds an idle touch source to keyboard sequences. It must not
    // disable the single-keyboard planner for modifiers and special keys.
    if (![source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_NONE]
        && !([source[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_POINTER]
             && [source[FB_KEY_PARAMETERS] isKindOfClass:NSDictionary.class]
             && [source[FB_KEY_PARAMETERS][FB_PARAMETERS_KEY_POINTER_TYPE] isEqual:FB_POINTER_TYPE_TOUCH])) {
      return nil;
    }
    for (NSDictionary *item in source[FB_KEY_ACTIONS]) {
      if (![item[FB_KEY_TYPE] isEqual:FB_ACTION_ITEM_TYPE_PAUSE]) {
        return nil;
      }
      NSNumber *delay = FBOptDuration(item, @0, nil);
      if (nil == delay) {
        return nil;
      }
      hasSharedWait |= delay.doubleValue > 0;
    }
  }
  if (nil == keyboard || !hasSharedWait) {
    return keyboard;
  }

  // The modifier planner dispatches separate records. Fold idle sources into
  // its delays, including ticks after the end of the keyboard sequence.
  NSArray<NSNumber *> *offsets = FBTickOffsets(validated, nil);
  if (nil == offsets) {
    return nil;
  }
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

- (BOOL)requiresKeyRecords
{
  if (![XCPointerEvent.class fb_areKeyEventsSupported]) {
    return NO;
  }
  NSArray *items = [[self singleKeyAction] objectForKey:FB_KEY_ACTIONS];
  if (![items isKindOfClass:NSArray.class]) {
    return NO;
  }
  NSMutableSet<NSString *> *pressed = [NSMutableSet set];
  for (id item in items) {
    id value = [item isKindOfClass:NSDictionary.class] ? [item objectForKey:@"value"] : nil;
    if (![value isKindOfClass:NSString.class]) {
      continue;
    }
    if (FBRequiresKeyRecord(value)) {
      return YES;
    }
    // Repeated key downs are only supported by the planner
    id type = [item objectForKey:@"type"];
    if ([type isEqual:FB_ACTION_ITEM_TYPE_KEY_UP]) {
      [pressed removeObject:value];
    } else if ([type isEqual:FB_ACTION_ITEM_TYPE_KEY_DOWN]) {
      if ([pressed containsObject:value]) {
        return YES;
      }
      [pressed addObject:value];
    }
  }
  return NO;
}

- (BOOL)verifyKeyItemsInChain:(FBW3CKeyItemsChain *)chain
                  forActionId:(NSString *)actionId
                        error:(NSError **)error
{
  // A repeated key down of a pressed key does not press it again
  NSMutableOrderedSet<FBKeyDownItem *> *pressedItems = [NSMutableOrderedSet orderedSet];
  NSMutableDictionary<NSString *, FBKeyDownItem *> *pressedByValue = [NSMutableDictionary dictionary];
  // Modifiers released by the NULL key may still get their own key up
  NSMutableSet<NSString *> *releasedByNull = [NSMutableSet set];
  double totalPausesMs = 0;
  for (FBW3CKeyItem *item in chain.items) {
    if ([item isKindOfClass:FBKeyPauseItem.class]) {
      totalPausesMs += ((FBKeyPauseItem *)item).duration;
      if (totalPausesMs > MAX_ACTIONS_PAUSES_MS) {
        NSString *description = [NSString stringWithFormat:@"The total duration of pauses in '%@' must not exceed %@ seconds",
                                 actionId, @(MAX_ACTIONS_PAUSES_MS / 1000)];
        return [[FBErrorBuilder.builder withDescription:description] buildError:error];
      }
    } else if ([item isKindOfClass:FBKeyDownItem.class]) {
      FBKeyDownItem *downItem = (FBKeyDownItem *)item;
      [releasedByNull removeObject:downItem.value];
      if (nil == pressedByValue[downItem.value]) {
        pressedByValue[downItem.value] = downItem;
        [pressedItems addObject:downItem];
      }
      NSNumber *downModifier = FBToMetaModifier(downItem.value);
      if (nil != downModifier && 0 == downModifier.unsignedIntegerValue) {
        // The NULL key releases all the pressed modifiers
        for (NSString *value in pressedByValue.allKeys) {
          if ([FBToMetaModifier(value) unsignedIntegerValue] > 0) {
            FBKeyDownItem *pressed = pressedByValue[value];
            if (nil != pressed) {
              [pressedItems removeObject:pressed];
            }
            [pressedByValue removeObjectForKey:value];
            [releasedByNull addObject:value];
          }
        }
      }
    } else if ([item isKindOfClass:FBKeyUpItem.class]) {
      FBKeyUpItem *upItem = (FBKeyUpItem *)item;
      FBKeyDownItem *downItem = pressedByValue[upItem.value];
      if (nil == downItem && [releasedByNull containsObject:upItem.value]) {
        [releasedByNull removeObject:upItem.value];
        continue;
      }
      if (nil == downItem) {
        NSString *description = [NSString stringWithFormat:@"Key Up action '%@' is not balanced with a preceding Key Down one in '%@'", upItem.value, upItem.actionItem];
        return [[FBErrorBuilder.builder withDescription:description] buildError:error];
      }
      [pressedByValue removeObjectForKey:upItem.value];
      [pressedItems removeObject:downItem];
    }
  }
  if (pressedItems.count > 0) {
    FBKeyDownItem *downItem = pressedItems.firstObject;
    NSString *description = [NSString stringWithFormat:@"Key Down action '%@' must have a closing Key Up successor in '%@'", downItem.value, downItem.actionItem];
    return [[FBErrorBuilder.builder withDescription:description] buildError:error];
  }
  return YES;
}

+ (XCPointerEventPath *)modifiersPathWithFlags:(NSUInteger)flags
{
  XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTextInput];
  // Presses/releases the actual modifier keys
  [path setModifiers:flags mergeWithCurrentModifierFlags:NO atOffset:0];
  return path;
}

- (nullable XCSynthesizedEventRecord *)keyRecordWithPath:(XCPointerEventPath *)path
                                   beginsPersistentState:(BOOL)begins
                                     endsPersistentState:(BOOL)ends
                                                   error:(NSError **)error
{
  FBGestureCoordinateContext *context = [FBGestureCoordinateContext contextWithDisplayRequired:NO error:error];
  XCSynthesizedEventRecord *record = nil == context ? nil : [self eventRecordForContext:context error:error];
  if (nil == record) {
    return nil;
  }
  [record addPointerEventPath:path];
  record.beginsPersistentState = begins;
  record.endsPersistentState = ends;
  return record;
}

- (nullable FBKeyActionStep *)keyStepWithPath:(XCPointerEventPath *)path
                        beginsPersistentState:(BOOL)begins
                          endsPersistentState:(BOOL)ends
                                        error:(NSError **)error
{
  XCSynthesizedEventRecord *record = [self keyRecordWithPath:path
                                       beginsPersistentState:begins
                                         endsPersistentState:ends
                                                       error:error];
  if (nil == record) {
    return nil;
  }
  FBKeyActionStep *step = [FBKeyActionStep new];
  step.record = record;
  step.beginsPersistentState = begins;
  step.endsPersistentState = ends;
  return step;
}

// Plans the accumulated text (if any) as a single action
static void FBFlushText(NSMutableString *text, NSMutableArray<FBKeyAction *> *actions)
{
  if (0 == text.length) {
    return;
  }
  FBKeyAction *action = [FBKeyAction new];
  action.kind = FBKeyActionKindText;
  action.value = text.copy;
  [actions addObject:action];
  [text setString:@""];
}

- (nullable NSArray<FBKeyAction *> *)keyActionsWithError:(NSError **)error
{
  NSDictionary<NSString *, id> *action = [self singleKeyAction];
  NSString *actionId = [action objectForKey:FB_KEY_ID];
  if (![actionId isKindOfClass:NSString.class] || 0 == actionId.length) {
    NSString *description = [NSString stringWithFormat:@"The mandatory action %@ field is missing or empty for '%@'", FB_KEY_ID, action];
    [[FBErrorBuilder.builder withDescription:description] buildError:error];
    return nil;
  }
  FBW3CKeyItemsChain *chain = [self keyItemsChainWithKeyAction:action forActionId:actionId error:error];
  if (nil == chain) {
    return nil;
  }

  // Every physical key is either pressed or released. Regular keys are typed when they go down,
  // so the modifiers pressed at that moment apply regardless of the order of the releases.
  NSMutableArray<FBKeyAction *> *result = [NSMutableArray array];
  NSMutableSet<NSString *> *pressedKeys = [NSMutableSet set];
  NSMutableString *pendingText = [NSMutableString string];
  for (FBW3CKeyItem *item in chain.items) {
    if ([item isKindOfClass:FBKeyPauseItem.class]) {
      double durationMs = ((FBKeyPauseItem *)item).duration;
      if (durationMs <= 0) {
        continue;
      }
      FBFlushText(pendingText, result);
      FBKeyAction *delay = [FBKeyAction new];
      delay.kind = FBKeyActionKindDelay;
      delay.delay = durationMs / 1000.0;
      [result addObject:delay];
      continue;
    }

    BOOL isKeyDown = [item isKindOfClass:FBKeyDownItem.class];
    NSString *value = isKeyDown ? ((FBKeyDownItem *)item).value : ((FBKeyUpItem *)item).value;
    if (!isKeyDown && ![pressedKeys containsObject:value]) {
      // A key up of a released key
      continue;
    }
    // A repeated key down is dispatched again, while the key stays pressed once
    NSUInteger oldFlags = FBHeldModifierFlags(pressedKeys);
    if (isKeyDown) {
      [pressedKeys addObject:value];
    } else {
      [pressedKeys removeObject:value];
    }

    NSNumber *modifier = FBToMetaModifier(value);
    if (nil != modifier) {
      if (isKeyDown && 0 == modifier.unsignedIntegerValue) {
        // The NULL key releases all the modifiers
        for (NSString *pressedKey in pressedKeys.copy) {
          if ([FBToMetaModifier(pressedKey) unsignedIntegerValue] > 0) {
            [pressedKeys removeObject:pressedKey];
          }
        }
      }
      NSUInteger newFlags = FBHeldModifierFlags(pressedKeys);
      if (newFlags == oldFlags) {
        continue;
      }
      FBFlushText(pendingText, result);
      FBKeyAction *modifiers = [FBKeyAction new];
      modifiers.kind = FBKeyActionKindModifiers;
      modifiers.modifierFlags = newFlags;
      [result addObject:modifiers];
      continue;
    }
    if (!isKeyDown) {
      continue;
    }

    NSString *key = FBMapToXCUIKeyboardKey(value);
    NSString *text = FBMapIfSpecialCharacter(value);
    if (nil == key && 0 == text.length) {
      NSString *description = [NSString stringWithFormat:@"The key '%@' in '%@' is not supported", value, actionId];
      [[FBErrorBuilder.builder withDescription:description] buildError:error];
      return nil;
    }
    unichar code = [value characterAtIndex:0];
    BOOL isDeletion = 0xE003 == code || 0xE017 == code || 0xE05D == code;
    if (nil == key && oldFlags > 0 && isDeletion) {
      // Delete keys are only delivered as text, which cannot carry modifiers
      NSString *description = [NSString stringWithFormat:@"The key '%@' in '%@' is not supported while modifier keys are pressed", value, actionId];
      [[FBErrorBuilder.builder withDescription:description] buildError:error];
      return nil;
    }
    NSString *shifted = text.uppercaseString;
    if (nil == key && FBKeyModifierShift == oldFlags && shifted.length == text.length && ![shifted isEqualToString:text]) {
      // Shifted letters are typed as text: physical devices ignore them when sent as modified keys
      [pendingText appendString:shifted];
      continue;
    }
    if (nil == key && 0 == oldFlags) {
      [pendingText appendString:text];
      continue;
    }
    FBFlushText(pendingText, result);
    FBKeyAction *keyAction = [FBKeyAction new];
    keyAction.kind = FBKeyActionKindKey;
    keyAction.value = key ?: text;
    keyAction.modifierFlags = oldFlags;
    [result addObject:keyAction];
  }
  FBFlushText(pendingText, result);
  return result.copy;
}

// XCTest calculates modifier key events for a whole record upfront, so keys typed under a modifier
// go to their own records. The modifiers survive between the records thanks to the persistent state.
- (nullable NSArray<FBKeyActionStep *> *)keyActionStepsWithError:(NSError **)error
{
  NSArray<FBKeyAction *> *actions = [self keyActionsWithError:error];
  if (nil == actions) {
    return nil;
  }

  NSMutableArray<FBKeyActionStep *> *result = [NSMutableArray array];
  NSUInteger heldFlags = 0;
  for (FBKeyAction *action in actions) {
    if (FBKeyActionKindDelay == action.kind) {
      FBKeyActionStep *step = [FBKeyActionStep new];
      step.delay = action.delay;
      [result addObject:step];
      continue;
    }

    XCPointerEventPath *path;
    BOOL begins = NO, ends = NO;
    if (FBKeyActionKindModifiers == action.kind) {
      path = [self.class modifiersPathWithFlags:action.modifierFlags];
      begins = 0 == heldFlags;
      ends = 0 == action.modifierFlags;
      heldFlags = action.modifierFlags;
    } else if (FBKeyActionKindText == action.kind) {
      path = [[XCPointerEventPath alloc] initForTextInput];
      [path typeText:action.value
            atOffset:0
         typingSpeed:FBConfiguration.sharedInstance.maxTypingFrequency
        shouldRedact:YES];
    } else {
      path = [[XCPointerEventPath alloc] initForTextInput];
      [path typeKey:action.value modifiers:action.modifierFlags atOffset:0];
    }
    FBKeyActionStep *step = [self keyStepWithPath:path beginsPersistentState:begins endsPersistentState:ends error:error];
    if (nil == step) {
      return nil;
    }
    [result addObject:step];
  }
  return result.copy;
}

- (BOOL)performKeyActionsWithError:(NSError **)error
{
  NSArray<FBKeyActionStep *> *steps = [self keyActionStepsWithError:error];
  if (nil == steps) {
    return NO;
  }

  BOOL areModifiersPressed = NO;
  @try {
    for (FBKeyActionStep *step in steps) {
      XCSynthesizedEventRecord *record = step.record;
      if (nil == record) {
        [NSThread sleepForTimeInterval:step.delay];
        continue;
      }
      areModifiersPressed |= step.beginsPersistentState;
      if (![FBXCTestDaemonsProxy synthesizeEventWithRecord:record error:error]) {
        return NO;
      }
      if (step.endsPersistentState) {
        areModifiersPressed = NO;
      }
    }
    return YES;
  } @finally {
    if (areModifiersPressed) {
      // Do not leave the modifiers pressed if something went wrong
      XCSynthesizedEventRecord *record = [self keyRecordWithPath:[self.class modifiersPathWithFlags:0]
                                           beginsPersistentState:NO
                                             endsPersistentState:YES
                                                           error:nil];
      if (nil != record) {
        [FBXCTestDaemonsProxy synthesizeEventWithRecord:record error:nil];
      }
    }
  }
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
    for (id item in actionItems) {
      if (![item isKindOfClass:NSDictionary.class]) {
        FBInvalidActionArgument(@"Each action item must be an object", error);
        return nil;
      }
    }
    if (0 == actionItems.count) {
      [FBLogger logFmt:@"Action items in the action id '%@' had an empty array. Skipping the action.", actionId];
      continue;
    }

    [validatedActions addObject:action];
  }
  return validatedActions.copy;
}

- (BOOL)actionsRequireDisplay:(NSArray<NSDictionary<NSString *, id> *> *)actions
{
  for (NSDictionary<NSString *, id> *action in actions) {
    if (![action[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_POINTER]) {
      continue;
    }
    for (NSDictionary *item in action[FB_KEY_ACTIONS]) {
      if (![item[FB_ACTION_ITEM_KEY_TYPE] isEqual:FB_ACTION_ITEM_TYPE_PAUSE]) {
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

- (nullable XCSynthesizedEventRecord *)synthesizeWithError:(NSError **)error
{
  self.tapGroups = @[];
  self.holdPaths = nil;
  self.overlappingSteps = nil;
  NSArray<NSDictionary<NSString *, id> *> *actions = [self validatedActionsWithError:error];
  if (nil == actions) {
    return nil;
  }
  NSArray<NSNumber *> *offsets = FBTickOffsets(actions, error);
  if (nil == offsets) {
    return nil;
  }
  self.tickOffsets = offsets;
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
  NSMutableArray<XCPointerEventPath *> *paths = [NSMutableArray array];
  for (NSDictionary<NSString *, id> *actionDescription in actions) {
    if ([actionDescription[FB_KEY_TYPE] isEqual:FB_ACTION_TYPE_NONE]) {
      continue;
    }
    NSString *actionId = actionDescription[FB_KEY_ID];
    NSArray<XCPointerEventPath *> *eventPaths = [self eventPathsWithActionDescription:actionDescription forActionId:actionId coordinateContext:coordinateContext error:error];
    if (nil == eventPaths) {
      return nil;
    }
    [paths addObjectsFromArray:eventPaths];
  }
  self.holdPaths = FBAddEventPaths(eventRecord, paths, self.taps);
  self.tapContext = coordinateContext;
  // Bound waits outside XCTest just as we bound sleeps in the keyboard planner.
  if (self.duration - eventRecord.maximumOffset > FBMillisToSeconds(MAX_ACTIONS_PAUSES_MS)) {
    FBInvalidActionArgument([NSString stringWithFormat:@"Trailing pauses must not exceed %@ seconds",
                             @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
    return nil;
  }
  NSArray<NSArray<FBW3CTap *> *> *groups = FBGroupTaps(self.taps);
  if (groups.count == 1 && !self.holdPaths) {
    self.overlappingSteps = FBOverlappingSteps(paths, self.taps);
  }
  self.taps = nil;
  if (groups.count > 1) {
    double idleMs = offsets.lastObject.doubleValue;
    for (NSArray<FBW3CTap *> *group in groups) {
      NSUInteger lastUp = 0;
      for (FBW3CTap *tap in group) {
        lastUp = MAX(lastUp, tap.up);
      }
      idleMs -= offsets[lastUp].doubleValue - offsets[group.firstObject.down].doubleValue;
    }
    if (idleMs > MAX_ACTIONS_PAUSES_MS) {
      FBInvalidActionArgument([NSString stringWithFormat:@"Total waits between tap records must not exceed %@ seconds",
                               @(MAX_ACTIONS_PAUSES_MS / 1000)], error);
      return nil;
    }
    self.tapGroups = groups;
    self.tapOrientation = eventRecord.interfaceOrientation;
  }
  return eventRecord;
}

- (nullable id)touchStreamProxy
{
  // The stream uses the main display's point dimensions. An iPad can
  // enumerate additional screens even with the app on its main screen.
  // Single-display commands already checked the display at validation.
  if (!FBTouchStreamClass() || (self.tapContext.usesWindowCoordinates
      && self.tapContext.screen.displayID != XCUIScreen.mainScreen.displayID)) {
    return nil;
  }
  id proxy = FBXCTestDaemonsProxy.testRunnerProxy;
  return [proxy respondsToSelector:@selector(_XCT_synthesizeEvent:implicitConfirmationInterval:completion:)] ? proxy : nil;
}

static BOOL FBDispatchTouchStream(id proxy, XCSynthesizedEventRecord *stream, NSError **error)
{
  // The high-level synthesizer rejects a target frame. Send the
  // stream to XCTest directly and never replay on a dispatch error.
  __block NSError *failure = nil;
  [FBRunLoopSpinner spinUntilSignaled:^(void (^done)(void)) {
    [proxy _XCT_synthesizeEvent:stream implicitConfirmationInterval:1 completion:^(NSError *err) {
      failure = err;
      done();
    }];
  }];
  if (failure && error) {
    *error = failure;
  }
  return failure == nil;
}

- (BOOL)dispatchTouchRecord:(XCSynthesizedEventRecord *)record error:(NSError **)error
{
  id proxy = self.holdPaths || self.overlappingSteps ? self.touchStreamProxy : nil;
  if (proxy) {
    XCSynthesizedEventRecord *stream = self.holdPaths
      ? FBRecordForHold(self.holdPaths, self.tapContext.screen)
      : FBRecordForTouchSteps(self.overlappingSteps, self.tapContext.screen);
    if (stream) {
      return FBDispatchTouchStream(proxy, stream, error);
    }
  }
  return [FBXCTestDaemonsProxy synthesizeEventWithRecord:record wakeOnCompletion:self.hasRepeatedTaps error:error];
}

- (BOOL)hasRepeatedTaps
{
  return self.tapGroups.count > 1;
}

// Do not add the time spent in XCTest to each requested pause.
static void FBWaitUntil(NSTimeInterval deadline)
{
  NSTimeInterval remaining = deadline - NSProcessInfo.processInfo.systemUptime;
  if (remaining > 0) {
    [NSThread sleepForTimeInterval:remaining];
  }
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

- (NSUInteger)tapGroupCountForRecordAtIndex:(NSUInteger)index timed:(BOOL)timed
{
  NSUInteger fingers = self.tapGroups[index].count;
  if (fingers > (timed ? FBMaxStreamFingers : 2)) {
    return 1;
  }
  double start = self.tickOffsets[self.tapGroups[index].firstObject.down].doubleValue;
  double previous = start;
  BOOL needsStream = fingers > 2;
  BOOL batchStaggered = NO;
  NSUInteger count = 0;
  NSUInteger limit = MIN(self.tapGroups.count - index, 10u);
  for (; count < limit; count++) {
    NSArray<FBW3CTap *> *group = self.tapGroups[index + count];
    if (group.count > FBMaxStreamFingers) {
      break;
    }
    BOOL staggered;
    NSUInteger lastLift = FBLastBatchedLift(group, count == 0, &staggered);
    // Indexed lifts expect one event per step. Synchronized long presses
    // can add a stationary sample, so keep their streams separate.
    if (lastLift == NSNotFound || (!timed && staggered) || (count > 0 && staggered != batchStaggered)) {
      break;
    }
    double down = self.tickOffsets[group.firstObject.down].doubleValue;
    double up = self.tickOffsets[lastLift].doubleValue;
    if ((!timed && (group.count != fingers || up > start))
        || down - previous > FBMaxTapGapMs || up - down > FBMaxTapHoldMs
        || up - start > FBMaxTapStreamMs) {
      break;
    }
    batchStaggered = staggered;
    needsStream |= staggered || up > start || group.count != fingers;
    previous = up;
  }
  return timed && !needsStream ? 1 : MAX(count, 1u);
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
  id<XCUIElementSnapshot> snapshot = [element snapshotWithError:error];
  if (nil == snapshot) {
    return nil;
  }
  if (CGRectIsEmpty(snapshot.frame)) {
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
  CGPoint point = nil == previous ? CGPointZero : previous.point;
  for (FBPointerMoveItem *move in tap.moves) {
    id origin = move.actionItem[FB_ACTION_ITEM_KEY_ORIGIN];
    if ([origin isEqual:FB_ORIGIN_TYPE_POINTER]) {
      point.x += [move.actionItem[FB_ACTION_ITEM_KEY_X] doubleValue];
      point.y += [move.actionItem[FB_ACTION_ITEM_KEY_Y] doubleValue];
    } else if ([origin isKindOfClass:XCUIElement.class]) {
      // The element may move again between the move tick and the press.
      FBWaitUntil(base + FBMillisToSeconds(MIN(move.offset, start)));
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
      point = CGPointMake([move.actionItem[FB_ACTION_ITEM_KEY_X] doubleValue],
                          [move.actionItem[FB_ACTION_ITEM_KEY_Y] doubleValue]);
    }
  }
  position.point = point;
  // Use the idle part of a gap for the window lookup. Dispatch checks
  // orientation again in case it changes during the remaining wait.
  if (position.viewportOrigin != nil && base + FBMillisToSeconds(start) > NSProcessInfo.processInfo.systemUptime) {
    [self updateTapOrientation:self.application.interfaceOrientation];
    if (nil == [position screenPointForOrientation:self.tapOrientation error:error]) {
      return nil;
    }
  }
  return position;
}

- (nullable XCSynthesizedEventRecord *)tapRecordAtIndex:(NSUInteger)index
                                                 count:(NSUInteger)count
                                                 start:(double)start
                                                 timed:(BOOL)timed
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
    for (NSUInteger i = 0; i < count && !rotated; i++) {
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
        double down = count > 1 && !timed ? 2 * (double)i : self.tickOffsets[tap.down].doubleValue - start;
        double up = count > 1 && !timed ? down + 1 : self.tickOffsets[tap.up].doubleValue - start;
        XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTouchAtPoint:position.CGPointValue
                                                                           offset:FBMillisToSeconds(down)];
        [path liftUpAtOffset:FBMillisToSeconds(up)];
        [paths addObject:path];
      }
      if (rotated) {
        break;
      }
      if (timed) {
        // Keep paths paired with their taps. The ordinary XCTest fallback
        // can reorder simultaneous presses by release time.
        for (XCPointerEventPath *path in paths) {
          [record addPointerEventPath:path];
        }
      } else {
        self.holdPaths = FBAddEventPaths(record, paths, group);
        self.overlappingSteps = count == 1 && !self.holdPaths ? FBOverlappingSteps(paths, group) : nil;
      }
    }
    // Retry only the unsent record, without replaying relative moves.
    if (!rotated) {
      return record;
    }
  }
  [[[FBErrorBuilder builder] withDescription:@"The interface kept rotating while resolving tap coordinates"]
    buildError:error];
  return nil;
}

- (BOOL)performRepeatedTapsWithError:(NSError **)error
{
  // synthesizeWithError: has already validated every input, including the
  // last element origin. Re-resolve later element moves after prior taps.
  NSMutableDictionary<NSString *, FBW3CTapPosition *> *positions = [NSMutableDictionary dictionary];
  NSTimeInterval base = NSProcessInfo.processInfo.systemUptime;
  NSUInteger index = 0;
  BOOL allowStream = YES;
  while (index < self.tapGroups.count) {
    NSUInteger count = allowStream ? [self tapGroupCountForRecordAtIndex:index timed:YES] : 1;
    id proxy = count > 1 ? self.touchStreamProxy : nil;
    if (!proxy) {
      count = [self tapGroupCountForRecordAtIndex:index timed:NO];
    }
    // Keep speculative positions local until we have composed the stream.
    NSMutableDictionary *nextPositions = proxy ? [NSMutableDictionary dictionary] : positions;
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
    // The interface may rotate during a pause. Sample it at dispatch.
    FBWaitUntil(base + FBMillisToSeconds(start));
    XCSynthesizedEventRecord *record = [self tapRecordAtIndex:index count:count start:start timed:proxy != nil error:error];
    if (nil == record) {
      return NO;
    }
    XCSynthesizedEventRecord *stream = nil;
    if (proxy) {
      NSMutableArray *taps = [NSMutableArray arrayWithCapacity:record.eventPaths.count];
      for (NSUInteger i = 0; i < count; i++) {
        [taps addObjectsFromArray:self.tapGroups[index + i]];
      }
      stream = FBRecordForTouchSteps(FBTouchSteps(record.eventPaths, taps), self.tapContext.screen);
      if (!stream) {
        // No events were sent. Replan from the last committed positions
        // so a relative move is never applied twice on fallback.
        allowStream = NO;
        continue;
      }
      [positions addEntriesFromDictionary:nextPositions];
    }
    index += count;
    // A late record must not consume the pause following that record.
    base = NSProcessInfo.processInfo.systemUptime - FBMillisToSeconds(start);
    BOOL sent = stream ? FBDispatchTouchStream(proxy, stream, error) : [self dispatchTouchRecord:record error:error];
    if (!sent) {
      return NO;
    }
    // Even if XCTest returns early, only sleep for the validated idle time.
    NSTimeInterval end = FBMillisToSeconds(start) + (count > 1 && !stream ? 0 : record.maximumOffset);
    base = MIN(base, NSProcessInfo.processInfo.systemUptime - end);
  }
  FBWaitUntil(base + self.duration);
  return YES;
}

@end
#endif

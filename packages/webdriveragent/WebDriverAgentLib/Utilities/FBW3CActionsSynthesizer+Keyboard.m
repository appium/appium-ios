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
#import "FBConfiguration.h"
#import "FBMacros.h"
#import "FBGestureCoordinateContext.h"
#import "FBW3CActionsHelpers.h"
#import "FBXCodeCompatibility.h"
#import "FBXCTestDaemonsProxy.h"
#import "XCPointerEvent.h"

static NSString *const FB_ACTION_ITEM_TYPE_KEY_UP = @"keyUp";
static NSString *const FB_ACTION_ITEM_TYPE_KEY_DOWN = @"keyDown";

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

@implementation FBW3CActionsSynthesizer (Keyboard)

- (nullable FBW3CKeyItemsChain *)keyItemsChainWithKeyAction:(NSDictionary<NSString *, id> *)actionDescription
                                                forActionId:(NSString *)actionId
                                                tickOffsets:(nullable NSArray<NSNumber *> *)tickOffsets
                                                      error:(NSError **)error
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
  for (NSDictionary<NSString *, id> *actionItem in actionItems) {
    id actionItemType = [actionItem objectForKey:FB_KEY_TYPE];
    if (![actionItemType isKindOfClass:NSString.class]) {
      NSString *description = [NSString stringWithFormat:@"The %@ property is mandatory to set for '%@' action item", FB_KEY_TYPE, actionItem];
      FBInvalidActionArgument(description, error);
      return nil;
    }

    Class keyItemClass = [keyItemsMapping objectForKey:actionItemType];
    if (nil == keyItemClass) {
      NSString *description = [NSString stringWithFormat:@"'%@' action item type '%@' is not supported. Only the following action item types are supported: %@", actionId, actionItemType, supportedActionItemTypes];
      FBInvalidActionArgument(description, error);
      return nil;
    }

    NSUInteger index = chain.items.count;
    double offset = tickOffsets ? tickOffsets[index].doubleValue : chain.durationOffset;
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

- (nullable NSArray<XCPointerEventPath *> *)eventPathsWithKeyAction:(NSDictionary<NSString *, id> *)actionDescription
                                                       forActionId:(NSString *)actionId
                                                             error:(NSError **)error
{
  FBW3CKeyItemsChain *chain = [self keyItemsChainWithKeyAction:actionDescription
                                                  forActionId:actionId
                                                  tickOffsets:self.tickOffsets
                                                        error:error];
  return nil == chain ? nil : [chain asEventPathsWithError:error];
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
        FBInvalidActionArgument(description, error);
        return NO;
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
  // Shared waits are already separate items here, so the original tick indices no longer apply.
  FBW3CKeyItemsChain *chain = [self keyItemsChainWithKeyAction:action
                                                  forActionId:actionId
                                                  tickOffsets:nil
                                                        error:error];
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

@end

#endif

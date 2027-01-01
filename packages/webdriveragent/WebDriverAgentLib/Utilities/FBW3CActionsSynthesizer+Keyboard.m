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

typedef NS_ENUM(NSUInteger, FBKeyItemKind) {
  FBKeyItemDown,
  FBKeyItemUp,
  FBKeyItemPause,
};

// One parsed WebDriver action. Only pauses have a duration.
@interface FBW3CKeyItem : NSObject
@property (nonatomic) FBKeyItemKind kind;
@property (nonatomic) NSDictionary *actionItem;
// Only keyDown and keyUp carry a validated value.
@property (nonatomic, copy) NSString *value;
@property (nonatomic) double offset;
@property (nonatomic) double duration;
@end

@implementation FBW3CKeyItem
@end

static FBW3CKeyItem *FBParseKeyItem(NSDictionary *action, NSString *actionId, NSError **error)
{
  id type = action[FB_KEY_TYPE];
  if (![type isKindOfClass:NSString.class]) {
    FBInvalidActionArgument([NSString stringWithFormat:@"The %@ property is mandatory to set for '%@' action item",
                             FB_KEY_TYPE, action], error);
    return nil;
  }

  FBW3CKeyItem *item = [FBW3CKeyItem new];
  item.actionItem = action;
  if ([type isEqual:FB_ACTION_ITEM_TYPE_PAUSE]) {
    NSNumber *duration = FBOptDuration(action, @0, error);
    if (!duration) {
      return nil;
    }
    item.kind = FBKeyItemPause;
    item.duration = duration.doubleValue;
    return item;
  }
  if ([type isEqual:FB_ACTION_ITEM_TYPE_KEY_DOWN]) {
    item.kind = FBKeyItemDown;
  } else if ([type isEqual:FB_ACTION_ITEM_TYPE_KEY_UP]) {
    item.kind = FBKeyItemUp;
  } else {
    NSArray *supported = @[FB_ACTION_ITEM_TYPE_PAUSE, FB_ACTION_ITEM_TYPE_KEY_UP, FB_ACTION_ITEM_TYPE_KEY_DOWN];
    FBInvalidActionArgument([NSString stringWithFormat:@"'%@' action item type '%@' is not supported. Only the following action item types are supported: %@",
                             actionId, type, supported], error);
    return nil;
  }
  item.value = FBRequireValue(action, error);
  return item.value ? item : nil;
}

@interface FBW3CKeyItemsChain : NSObject
@property (nonatomic, copy) NSArray<FBW3CKeyItem *> *items;
@property (nonatomic) BOOL hasRepeatedKeyDown;
@end

@implementation FBW3CKeyItemsChain

// The chain is already validated. XCTest types text at release time, so
// group only key releases with the same shared offset.
- (NSArray<XCPointerEventPath *> *)asEventPathsWithError:(NSError **)error
{
  // One release cannot represent several downs. XCTest may also silently
  // drop touch or text when both are sent in the same record.
  if (self.hasRepeatedKeyDown) {
    FBInvalidActionArgument(@"Cannot combine repeated keyDown actions with another active input source", error);
    return nil;
  }

  NSMutableArray<XCPointerEventPath *> *paths = [NSMutableArray array];
  NSMutableString *text = [NSMutableString string];
  double offset = 0;
  for (FBW3CKeyItem *item in self.items) {
    // A modifier may be released by NULL without a matching keyUp.
    if (item.kind == FBKeyItemDown && FBRequiresKeyRecord(item.value)) {
      FBInvalidActionArgument(@"Cannot combine keys requiring separate records with another active input source", error);
      return nil;
    }
    if (item.kind != FBKeyItemUp) {
      continue;
    }
    if (text.length && item.offset > offset) {
      [paths addObject:[self textPath:text atOffset:offset]];
      text = [NSMutableString string];
    }
    offset = item.offset;
    [text appendString:FBMapIfSpecialCharacter(item.value)];
  }
  if (text.length) {
    [paths addObject:[self textPath:text atOffset:offset]];
  }
  return paths;
}

- (XCPointerEventPath *)textPath:(NSString *)text atOffset:(double)offset
{
  XCPointerEventPath *path = [[XCPointerEventPath alloc] initForTextInput];
  [path typeText:text
        atOffset:FBMillisToSeconds(offset)
     typingSpeed:FBConfiguration.sharedInstance.maxTypingFrequency
    shouldRedact:YES];
  return path;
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

// Left and right modifiers share a flag but can be released independently.
static NSUInteger FBUpdateModifiers(NSMutableSet<NSString *> *modifiers, FBW3CKeyItem *item, NSUInteger flag)
{
  if (item.kind == FBKeyItemUp) {
    [modifiers removeObject:item.value];
  } else if (flag == 0) {
    // WebDriver NULL releases all modifiers.
    [modifiers removeAllObjects];
  } else {
    [modifiers addObject:item.value];
  }
  NSUInteger flags = 0;
  for (NSString *key in modifiers) {
    flags |= FBToMetaModifier(key).unsignedIntegerValue;
  }
  return flags;
}

// XCUIKeyModifierShift
#define FBKeyModifierShift 2

@implementation FBW3CActionsSynthesizer (Keyboard)

- (nullable FBW3CKeyItemsChain *)keyItemsChainWithKeyAction:(NSDictionary<NSString *, id> *)actionDescription
                                                forActionId:(NSString *)actionId
                                                tickOffsets:(nullable NSArray<NSNumber *> *)tickOffsets
                                                      error:(NSError **)error
{
  NSArray<NSDictionary *> *actions = actionDescription[FB_KEY_ACTIONS];
  if (!actions.count) {
    [[FBErrorBuilder.builder withDescriptionFormat:@"It is mandatory to have at least one item defined for each action. Action with id '%@' contains none", actionId] buildError:error];
    return nil;
  }

  NSMutableArray<FBW3CKeyItem *> *items = [NSMutableArray arrayWithCapacity:actions.count];
  double elapsed = 0;
  for (NSDictionary *action in actions) {
    FBW3CKeyItem *item = FBParseKeyItem(action, actionId, error);
    if (!item) {
      return nil;
    }
    item.offset = tickOffsets ? tickOffsets[items.count].doubleValue : elapsed;
    elapsed += item.duration;
    [items addObject:item];
  }
  FBW3CKeyItemsChain *chain = [FBW3CKeyItemsChain new];
  chain.items = items;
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
  NSMutableDictionary<NSString *, FBW3CKeyItem *> *pressed = [NSMutableDictionary dictionary];
  // A modifier released by NULL may still get its own key up.
  NSMutableSet<NSString *> *releasedByNull = [NSMutableSet set];
  double totalPausesMs = 0;
  for (FBW3CKeyItem *item in chain.items) {
    if (item.kind == FBKeyItemPause) {
      totalPausesMs += item.duration;
      if (totalPausesMs > MAX_ACTIONS_PAUSES_MS) {
        NSString *description = [NSString stringWithFormat:@"The total duration of pauses in '%@' must not exceed %@ seconds",
                                 actionId, @(MAX_ACTIONS_PAUSES_MS / 1000)];
        FBInvalidActionArgument(description, error);
        return NO;
      }
      continue;
    }

    NSString *value = item.value;
    if (item.kind == FBKeyItemUp) {
      if (!pressed[value] && ![releasedByNull containsObject:value]) {
        return [[FBErrorBuilder.builder withDescriptionFormat:@"Key Up action '%@' is not balanced with a preceding Key Down one in '%@'",
                 value, item.actionItem] buildError:error];
      }
      [pressed removeObjectForKey:value];
      [releasedByNull removeObject:value];
      continue;
    }

    [releasedByNull removeObject:value];
    if (pressed[value]) {
      chain.hasRepeatedKeyDown = YES;
    } else {
      pressed[value] = item;
    }
    if ([FBToMetaModifier(value) isEqual:@0]) {
      for (NSString *key in pressed.allKeys) {
        if (FBToMetaModifier(key).unsignedIntegerValue > 0) {
          [pressed removeObjectForKey:key];
          [releasedByNull addObject:key];
        }
      }
    }
  }

  // Report the first unmatched down in input order without maintaining a second collection.
  if (pressed.count) {
    for (FBW3CKeyItem *item in chain.items) {
      if (item.kind == FBKeyItemDown && pressed[item.value] == item) {
        return [[FBErrorBuilder.builder withDescriptionFormat:@"Key Down action '%@' must have a closing Key Up successor in '%@'",
                 item.value, item.actionItem] buildError:error];
      }
    }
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

static BOOL FBAppendKeyPress(NSString *value, NSString *actionId, NSUInteger flags,
                            NSMutableString *pendingText, NSMutableArray<FBKeyAction *> *result,
                            NSError **error)
{
  NSString *key = FBMapToXCUIKeyboardKey(value);
  NSString *text = FBMapIfSpecialCharacter(value);
  if (nil == key && 0 == text.length) {
    NSString *description = [NSString stringWithFormat:@"The key '%@' in '%@' is not supported", value, actionId];
    [[FBErrorBuilder.builder withDescription:description] buildError:error];
    return NO;
  }
  unichar code = [value characterAtIndex:0];
  BOOL isDeletion = 0xE003 == code || 0xE017 == code || 0xE05D == code;
  if (nil == key && flags > 0 && isDeletion) {
    // Delete keys are only delivered as text, which cannot carry modifiers
    NSString *description = [NSString stringWithFormat:@"The key '%@' in '%@' is not supported while modifier keys are pressed", value, actionId];
    [[FBErrorBuilder.builder withDescription:description] buildError:error];
    return NO;
  }
  NSString *shifted = text.uppercaseString;
  if (nil == key && FBKeyModifierShift == flags && shifted.length == text.length && ![shifted isEqualToString:text]) {
    // Shifted letters are typed as text: physical devices ignore them when sent as modified keys
    [pendingText appendString:shifted];
    return YES;
  }
  if (nil == key && 0 == flags) {
    [pendingText appendString:text];
    return YES;
  }
  FBFlushText(pendingText, result);
  FBKeyAction *keyAction = [FBKeyAction new];
  keyAction.kind = FBKeyActionKindKey;
  keyAction.value = key ?: text;
  keyAction.modifierFlags = flags;
  [result addObject:keyAction];
  return YES;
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

  NSMutableArray<FBKeyAction *> *result = [NSMutableArray array];
  NSMutableString *pendingText = [NSMutableString string];
  NSMutableSet<NSString *> *modifiers = [NSMutableSet set];
  NSUInteger flags = 0;
  for (FBW3CKeyItem *item in chain.items) {
    if (item.kind == FBKeyItemPause) {
      if (item.duration > 0) {
        FBFlushText(pendingText, result);
        FBKeyAction *delay = [FBKeyAction new];
        delay.kind = FBKeyActionKindDelay;
        delay.delay = FBMillisToSeconds(item.duration);
        [result addObject:delay];
      }
      continue;
    }

    NSNumber *modifier = FBToMetaModifier(item.value);
    if (!modifier) {
      // Type every down, including repeats, with the modifiers held at that tick.
      if (item.kind == FBKeyItemDown && !FBAppendKeyPress(item.value, actionId, flags, pendingText, result, error)) {
        return nil;
      }
      continue;
    }

    NSUInteger nextFlags = FBUpdateModifiers(modifiers, item, modifier.unsignedIntegerValue);
    if (nextFlags != flags) {
      FBFlushText(pendingText, result);
      FBKeyAction *change = [FBKeyAction new];
      change.kind = FBKeyActionKindModifiers;
      change.modifierFlags = nextFlags;
      [result addObject:change];
      flags = nextFlags;
    }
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

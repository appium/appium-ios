/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBW3CActionsParser.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import "FBErrorBuilder.h"
#import "FBW3CActionsHelpers.h"

@interface FBW3CAction ()
@property (nonatomic) FBW3CActionKind kind;
@property (nonatomic) double offset;
@property (nonatomic) double duration;
@property (nonatomic) double tickDuration;
@property (nonatomic, copy) NSString *value;
@property (nonatomic, copy) NSDictionary<NSString *, id> *actionItem;
@end

@implementation FBW3CAction
@end

@interface FBW3CInputSource ()
@property (nonatomic, copy) NSString *identifier;
@property (nonatomic) FBW3CSourceKind kind;
@property (nonatomic, copy) NSArray<FBW3CAction *> *items;
@property (nonatomic) BOOL isIdle;
@property (nonatomic) BOOL hasRepeatedKeyDown;
@end

@implementation FBW3CInputSource
@end

static NSString *const FB_ACTION_ITEM_KEY_VALUE = @"value";

static NSString *FBRequireValue(NSDictionary<NSString *, id> *actionItem, NSError **error)
{
  id value = [actionItem objectForKey:FB_ACTION_ITEM_KEY_VALUE];
  if (![value isKindOfClass:NSString.class] || [value length] == 0) {
    NSString *description = [NSString stringWithFormat:@"Key value must be present and should be a valid non-empty string for '%@'", actionItem];
    if (error) {
      *error = [[FBErrorBuilder.builder withDescription:description] build];
    }
    return nil;
  }
  NSRange r = [(NSString *)value rangeOfComposedCharacterSequenceAtIndex:0];
  return [(NSString *)value substringWithRange:r];
}

// JSON booleans bridge to NSNumber as well. WebDriver integers are safe integers.
static const double FBMaxSafeInteger = 9007199254740991.0;

typedef NS_ENUM(NSUInteger, FBActionNumberType) {
  FBActionNumber,
  FBActionInteger,
};

static BOOL FBNumberInRange(id value, double minimum, double maximum, FBActionNumberType type)
{
  if (![value isKindOfClass:NSNumber.class]
      || CFGetTypeID((__bridge CFTypeRef)value) == CFBooleanGetTypeID()) {
    return NO;
  }
  double number = [value doubleValue];
  return isfinite(number) && number >= minimum && number <= maximum
    && (type == FBActionNumber || number == trunc(number));
}

static BOOL FBValidatePointerProperties(NSDictionary<NSString *, id> *item, BOOL isMove, NSError **error)
{
  // Keep WDA's element-centre and implicit primary-button shortcuts.
  if (isMove && ((item[@"x"] && !FBNumberInRange(item[@"x"], -DBL_MAX, DBL_MAX, FBActionNumber))
                 || (item[@"y"] && !FBNumberInRange(item[@"y"], -DBL_MAX, DBL_MAX, FBActionNumber)))) {
    FBInvalidActionArgument(@"Pointer coordinates must be finite numbers", error);
    return NO;
  }
  if (!isMove && item[@"button"] && !FBNumberInRange(item[@"button"], 0, FBMaxSafeInteger, FBActionInteger)) {
    FBInvalidActionArgument(@"The button must be a non-negative integer", error);
    return NO;
  }
  // Existing force-press clients send null for an omitted pressure.
  id pressure = item[@"pressure"];
  if (nil != pressure && NSNull.null != pressure && !FBNumberInRange(pressure, 0, 1, FBActionNumber)) {
    FBInvalidActionArgument(@"Pressure must be a number between 0 and 1 inclusive", error);
    return NO;
  }
  // XCTest cannot inject all of these attributes, but malformed values must
  // still invalidate the entire sequence before its first tap.
  static const struct {
    NSString *name;
    double minimum;
    double maximum;
    FBActionNumberType type;
  } properties[] = {
    {@"width", 0, DBL_MAX, FBActionNumber},
    {@"height", 0, DBL_MAX, FBActionNumber},
    {@"tangentialPressure", -1, 1, FBActionNumber},
    {@"tiltX", -90, 90, FBActionInteger},
    {@"tiltY", -90, 90, FBActionInteger},
    {@"twist", 0, 359, FBActionInteger},
    {@"altitudeAngle", 0, M_PI_2, FBActionNumber},
    {@"azimuthAngle", 0, 2 * M_PI, FBActionNumber},
  };
  for (NSUInteger i = 0; i < sizeof(properties) / sizeof(properties[0]); i++) {
    id value = item[properties[i].name];
    if (value && !FBNumberInRange(value, properties[i].minimum, properties[i].maximum, properties[i].type)) {
      FBInvalidActionArgument([NSString stringWithFormat:@"Invalid pointer property '%@'", properties[i].name], error);
      return NO;
    }
  }
  return YES;
}

static FBW3CAction *FBParseItem(NSDictionary *item, FBW3CInputSource *source, NSError **error)
{
  FBW3CAction *action = [FBW3CAction new];
  action.actionItem = item;
  action.value = @"";
  NSString *type = item[@"type"];
  if ([type isEqual:@"pause"]) {
    action.kind = FBW3CPause;
  } else if (source.kind == FBW3CSourceNone) {
    FBInvalidActionArgument(@"A 'none' input source only supports pauses", error);
    return nil;
  } else if (![type isKindOfClass:NSString.class]) {
    NSString *message = [NSString stringWithFormat:@"The type property is mandatory to set for '%@' action item", item];
    if (source.kind == FBW3CSourceKey) {
      FBInvalidActionArgument(message, error);
    } else {
      [[FBErrorBuilder.builder withDescription:message] buildError:error];
    }
    return nil;
  } else if (source.kind == FBW3CSourceKey) {
    if (![type isEqual:@"keyDown"] && ![type isEqual:@"keyUp"]) {
      FBInvalidActionArgument([NSString stringWithFormat:@"'%@' action item type '%@' is not supported. Only the following action item types are supported: %@",
                               source.identifier, type, @[@"pause", @"keyUp", @"keyDown"]], error);
      return nil;
    }
    action.kind = [type isEqual:@"keyDown"] ? FBW3CKeyDown : FBW3CKeyUp;
    NSString *value = FBRequireValue(item, error);
    if (!value) {
      return nil;
    }
    action.value = value;
    return action;
  } else {
    if ([type isEqual:@"pointerMove"]) {
      action.kind = FBW3CPointerMove;
    } else if ([type isEqual:@"pointerDown"]) {
      action.kind = FBW3CPointerDown;
    } else if ([type isEqual:@"pointerUp"]) {
      action.kind = FBW3CPointerUp;
    } else {
      [[FBErrorBuilder.builder withDescriptionFormat:@"'%@' action item type '%@' is not supported. Only the following action item types are supported: %@",
       source.identifier, type, @[@"pause", @"pointerDown", @"pointerMove", @"pointerUp"]] buildError:error];
      return nil;
    }
    if (!FBValidatePointerProperties(item, action.kind == FBW3CPointerMove, error)) {
      return nil;
    }
  }
  if (action.kind == FBW3CPointerMove || action.kind == FBW3CPause) {
    NSNumber *duration = item[@"duration"] ?: @0;
    if (!FBNumberInRange(duration, 0, FBMaxSafeInteger, FBActionInteger)) {
      FBInvalidActionArgument(@"Duration must be a non-negative safe integer in milliseconds", error);
      return nil;
    }
    action.duration = duration.doubleValue;
  }
  return action;
}

static BOOL FBSetSourceKind(FBW3CInputSource *source, NSDictionary *input, NSError **error)
{
  NSString *type = input[@"type"];
  if ([type isEqual:@"none"]) {
    source.kind = FBW3CSourceNone;
  } else if ([type isEqual:@"key"]) {
    source.kind = FBW3CSourceKey;
  } else if ([type isEqual:@"pointer"]) {
    NSDictionary *parameters = input[@"parameters"];
    if (parameters && ![parameters isKindOfClass:NSDictionary.class]) {
      FBInvalidActionArgument(@"Pointer parameters must be an object", error);
      return NO;
    }
    NSString *pointer = parameters[@"pointerType"] ?: @"mouse";
    if ([pointer isEqual:@"touch"]) {
      source.kind = FBW3CSourceTouch;
    } else if ([pointer isEqual:@"mouse"]) {
      source.kind = FBW3CSourceMouse;
    } else if ([pointer isEqual:@"pen"]) {
      source.kind = FBW3CSourcePen;
    } else {
      FBInvalidActionArgument([NSString stringWithFormat:@"Unsupported pointer type '%@' for action '%@'", pointer, source.identifier], error);
      return NO;
    }
  } else {
    [[FBErrorBuilder.builder withDescriptionFormat:@"Only actions of '%@' types are supported. '%@' is given instead for action with id '%@'",
      @[@"pointer", @"key", @"none"], type, source.identifier] buildError:error];
    return NO;
  }
  return YES;
}

// Pair cancellations backwards. Adjacent cancels consume one another.
// Validate the cancelled input, but keep both slots as zero-length pauses.
static NSArray<FBW3CAction *> *FBParseItems(NSArray *items, FBW3CInputSource *source, NSError **error)
{
  BOOL pointer = source.kind != FBW3CSourceNone && source.kind != FBW3CSourceKey;
  BOOL cancelPrevious = NO;
  NSMutableArray *tokens = items.mutableCopy;
  source.isIdle = YES;
  for (NSUInteger i = items.count; i > 0; i--) {
    NSDictionary *item = items[i - 1];
    if (![item isKindOfClass:NSDictionary.class]) {
      FBInvalidActionArgument(@"Each action item must be an object", error);
      return nil;
    }
    BOOL cancel = pointer && [item[@"type"] isEqual:@"pointerCancel"];
    FBW3CAction *action = FBParseItem(cancel ? @{@"type": @"pause"} : item, source, error);
    if (!action) {
      return nil;
    }
    if (cancelPrevious || cancel) {
      action.kind = FBW3CPause;
      action.actionItem = @{@"type": @"pause", @"duration": @0};
      action.duration = 0;
      cancelPrevious = !cancelPrevious;
    }
    if (action.kind != FBW3CPause) {
      source.isIdle = NO;
    }
    tokens[i - 1] = action;
  }
  return tokens.copy;
}

static NSArray<NSNumber *> *FBScheduleTicks(NSArray<FBW3CInputSource *> *sources)
{
  NSMutableArray<NSNumber *> *offsets = [NSMutableArray array];
  for (FBW3CInputSource *source in sources) {
    NSUInteger i = 0;
    for (FBW3CAction *item in source.items) {
      if (i == offsets.count) {
        [offsets addObject:@(item.duration)];
      } else if (item.duration > offsets[i].doubleValue) {
        offsets[i] = @(item.duration);
      }
      i++;
    }
  }
  double elapsed = 0;
  for (NSUInteger i = 0; i < offsets.count; i++) {
    double duration = offsets[i].doubleValue;
    offsets[i] = @(elapsed);
    elapsed += duration;
  }
  [offsets addObject:@(elapsed)];
  for (FBW3CInputSource *source in sources) {
    NSUInteger i = 0;
    for (FBW3CAction *item in source.items) {
      item.offset = offsets[i].doubleValue;
      item.tickDuration = offsets[i + 1].doubleValue - item.offset;
      // Only a missing move duration inherits the tick, never an explicit zero.
      if (item.kind == FBW3CPointerMove && !item.actionItem[@"duration"]) {
        item.duration = item.tickDuration;
      }
      i++;
    }
  }
  return offsets.copy;
}

static BOOL FBValidateKeys(FBW3CInputSource *source, NSError **error)
{
  NSMutableDictionary<NSString *, FBW3CAction *> *pressed = [NSMutableDictionary dictionary];
  // A modifier released by NULL may still get its own key up.
  NSMutableSet<NSString *> *releasedByNull = [NSMutableSet set];
  double totalPausesMs = 0;
  for (FBW3CAction *item in source.items) {
    if (item.kind == FBW3CPause) {
      totalPausesMs += item.duration;
      if (totalPausesMs > MAX_ACTIONS_PAUSES_MS) {
        NSString *description = [NSString stringWithFormat:@"The total duration of pauses in '%@' must not exceed %@ seconds",
                                 source.identifier, @(MAX_ACTIONS_PAUSES_MS / 1000)];
        FBInvalidActionArgument(description, error);
        return NO;
      }
      continue;
    }

    NSString *value = item.value;
    if (item.kind == FBW3CKeyUp) {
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
      source.hasRepeatedKeyDown = YES;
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
    for (FBW3CAction *item in source.items) {
      if (item.kind == FBW3CKeyDown && pressed[item.value] == item) {
        return [[FBErrorBuilder.builder withDescriptionFormat:@"Key Down action '%@' must have a closing Key Up successor in '%@'",
                 item.value, item.actionItem] buildError:error];
      }
    }
  }
  return YES;
}

@implementation FBW3CActionTimeline

+ (nullable instancetype)parseActions:(NSArray *)actions error:(NSError **)error
{
  if (![actions isKindOfClass:NSArray.class] || !actions.count) {
    [[FBErrorBuilder.builder withDescription:@"Actions list cannot be empty"] buildError:error];
    return nil;
  }
  NSMutableSet<NSString *> *ids = [NSMutableSet set];
  NSMutableArray<FBW3CInputSource *> *sources = [NSMutableArray array];
  for (NSDictionary *input in actions) {
    if (![input isKindOfClass:NSDictionary.class]) {
      FBInvalidActionArgument(@"Each action source must be an object", error);
      return nil;
    }
    NSString *identifier = input[@"id"];
    if (![identifier isKindOfClass:NSString.class] || !identifier.length) {
      [[FBErrorBuilder.builder withDescriptionFormat:@"The mandatory action id field is missing or empty for '%@'", input] buildError:error];
      return nil;
    }
    if ([ids containsObject:identifier]) {
      [[FBErrorBuilder.builder withDescriptionFormat:@"Action id '%@' is not unique for '%@'", identifier, input] buildError:error];
      return nil;
    }
    [ids addObject:identifier];
    NSArray *items = input[@"actions"];
    if (!items) {
      [[FBErrorBuilder.builder withDescriptionFormat:@"It is mandatory to have at least one item defined for each action. Action with id '%@' contains none", identifier] buildError:error];
      return nil;
    }
    if (![items isKindOfClass:NSArray.class]) {
      FBInvalidActionArgument(@"The actions property must be an array", error);
      return nil;
    }
    if (!items.count) {
      continue; // Empty sources reserve their ids too.
    }
    FBW3CInputSource *source = [FBW3CInputSource new];
    source.identifier = identifier;
    if (!FBSetSourceKind(source, input, error)) {
      return nil;
    }
    source.items = FBParseItems(items, source, error);
    if (!source.items || (source.kind == FBW3CSourceKey && !FBValidateKeys(source, error))) {
      return nil;
    }
    [sources addObject:source];
  }
  FBW3CActionTimeline *timeline = [self new];
  timeline->_sources = sources.copy;
  timeline->_tickOffsets = FBScheduleTicks(sources);
  return timeline;
}

- (nullable FBW3CInputSource *)singleKeyboard
{
  FBW3CInputSource *keyboard = nil;
  for (FBW3CInputSource *source in self.sources) {
    if (source.kind == FBW3CSourceKey && !keyboard) {
      keyboard = source;
    } else if (source.kind == FBW3CSourceKey || !source.isIdle) {
      return nil;
    }
  }
  return keyboard;
}

@end
#endif

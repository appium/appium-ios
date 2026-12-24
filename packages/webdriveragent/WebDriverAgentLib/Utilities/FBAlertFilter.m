/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlertFilter.h"

#import "FBAlert-Private.h"
#import "FBElementUtils.h"
#import "FBLogger.h"
#import "NSExpression+FBFormat.h"

// Matched by appium-xcuitest-driver on SessionNotCreatedError to skip WDA startup retries.
static NSString *const FBAlertFilterErrorPrefix = @"Invalid autoAlertIgnorePredicate: ";

static NSString *FBFormatAlertFilterError(NSString *reason)
{
  return [FBAlertFilterErrorPrefix stringByAppendingString:reason ?: @"Unknown error"];
}

static BOOL FBIsSupportedAlertComparison(NSComparisonPredicate *comparison)
{
  if (comparison.comparisonPredicateModifier != NSDirectPredicateModifier ||
      comparison.leftExpression.expressionType != NSKeyPathExpressionType) {
    return NO;
  }
  NSString *key = comparison.leftExpression.keyPath;
  if ([key containsString:@"."]) {
    return NO;
  }
  NSExpression *right = comparison.rightExpression;
  NSPredicateOperatorType op = comparison.predicateOperatorType;
  BOOL equality = op == NSEqualToPredicateOperatorType || op == NSNotEqualToPredicateOperatorType;
  if ([key isEqualToString:@"isWDEnabled"] || [key isEqualToString:@"isWDSelected"]) {
    return equality && right.expressionType == NSConstantValueExpressionType &&
      [right.constantValue isKindOfClass:NSNumber.class] &&
      ([@YES isEqual:right.constantValue] || [@NO isEqual:right.constantValue]);
  }
  if (![@[@"wdType", @"wdName", @"wdLabel", @"wdValue", @"identifier"] containsObject:key]) {
    return NO;
  }
  if (op == NSInPredicateOperatorType && right.expressionType == NSAggregateExpressionType) {
    for (NSExpression *item in right.collection) {
      if (item.expressionType != NSConstantValueExpressionType ||
          ![item.constantValue isKindOfClass:NSString.class]) {
        return NO;
      }
    }
    return YES;
  }
  return (equality || op == NSBeginsWithPredicateOperatorType || op == NSEndsWithPredicateOperatorType ||
          op == NSContainsPredicateOperatorType) && right.expressionType == NSConstantValueExpressionType &&
    [right.constantValue isKindOfClass:NSString.class];
}

// Walk every branch before evaluating anything, including short-circuited branches.
static NSPredicate *FBCompileAlertPredicate(NSPredicate *input)
{
  if ([input isKindOfClass:NSCompoundPredicate.class]) {
    NSCompoundPredicate *compound = (NSCompoundPredicate *)input;
    NSMutableArray *children = [NSMutableArray array];
    for (NSPredicate *child in compound.subpredicates) {
      [children addObject:FBCompileAlertPredicate(child)];
    }
    return [[NSCompoundPredicate alloc] initWithType:compound.compoundPredicateType subpredicates:children];
  }
  if (![input isKindOfClass:NSComparisonPredicate.class]) {
    [NSException raise:NSInvalidArgumentException format:@"Expected a direct alert attribute comparison"];
  }
  NSComparisonPredicate *comparison = (NSComparisonPredicate *)input;
  if (comparison.predicateOperatorType == NSCustomSelectorPredicateOperatorType) {
    [NSException raise:NSInvalidArgumentException format:@"Custom operators are unsupported in alert filters"];
  }
  NSExpression *left = comparison.leftExpression;
  // Preserve the raw identifier without wdName's label fallback.
  if (left.expressionType != NSKeyPathExpressionType || ![left.keyPath isEqualToString:@"identifier"]) {
    left = [NSExpression fb_wdExpressionWithExpression:left];
  }
  NSComparisonPredicate *mapped =
    [NSComparisonPredicate predicateWithLeftExpression:left
                                       rightExpression:comparison.rightExpression
                                              modifier:comparison.comparisonPredicateModifier
                                                  type:comparison.predicateOperatorType
                                               options:comparison.options];
  if (!FBIsSupportedAlertComparison(mapped)) {
    [NSException raise:NSInvalidArgumentException format:@"Unsupported alert attribute or comparison"];
  }
  return mapped;
}

@implementation FBAlertFilter {
  NSPredicate *_predicate;
  BOOL _comparesType;
  BOOL _loggedFailure;
  NSString *_matchedNativeType;
}

+ (nullable instancetype)filterWithFormat:(id)format error:(NSString **)error
{
  if (![format isKindOfClass:NSString.class]) {
    if (error) {
      *error = FBFormatAlertFilterError(@"must be a string");
    }
    return nil;
  }
  if ([format length] == 0) {
    return nil;
  }
  @try {
    NSString *source = [format copy];
    NSPredicate *raw = [NSPredicate predicateWithFormat:source argumentArray:@[]];
    return [[self alloc] initWithFormat:source predicate:FBCompileAlertPredicate(raw)];
  } @catch (NSException *exception) {
    if (error) {
      NSString *reason = [exception.name isEqualToString:FBUnknownAttributeException]
        ? @"Supported attributes are type, name, label, value, identifier, enabled, selected"
        : exception.reason;
      *error = FBFormatAlertFilterError(reason);
    }
    return nil;
  }
}

- (instancetype)initWithFormat:(NSString *)format predicate:(NSPredicate *)predicate
{
  if ((self = [super init])) {
    _format = format;
    _predicate = predicate;
    _comparesType = [predicate isKindOfClass:NSComparisonPredicate.class] &&
      [((NSComparisonPredicate *)predicate).leftExpression.keyPath isEqualToString:@"wdType"];
  }
  return self;
}

- (BOOL)shouldIgnoreAlert:(FBAlert *)alert
{
  @try {
    // Only direct type comparisons remain valid across snapshots of the same native type.
    NSString *type = _comparesType ? alert.fb_nativeAlertType : nil;
    if ([type isEqualToString:_matchedNativeType]) {
      return YES;
    }
    BOOL matches = [alert matchesPredicate:_predicate];
    if (matches && nil != type) {
      _matchedNativeType = type;
    }
    return matches;
  } @catch (NSException *exception) {
    if (!_loggedFailure) {
      _loggedFailure = YES;
      [FBLogger logFmt:@"Cannot evaluate autoAlertIgnorePredicate, continuing automatic alert handling: %@",
                       exception.reason];
    }
    return NO;
  }
}

@end

/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlertFilter-Private.h"

#import "NSExpression+FBFormat.h"
#import "FBXCElementSnapshotWrapper+Helpers.h"

// Validate the expression tree without executing user input against sample values.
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
  if ([key hasPrefix:@"isWD"]) {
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

@implementation NSPredicate (FBFormat)

+ (instancetype)fb_predicateWithPredicate:(NSPredicate *)original
                       comparisonModifier:(NSPredicate *(^)(NSComparisonPredicate *))comparisonModifier
{
  if ([original isKindOfClass:NSCompoundPredicate.class]) {
    NSCompoundPredicate *compPred = (NSCompoundPredicate *)original;
    NSMutableArray *predicates = [NSMutableArray array];
    for (NSPredicate *predicate in [compPred subpredicates]) {
      NSPredicate *newPredicate = [self.class fb_predicateWithPredicate:predicate
                                                     comparisonModifier:comparisonModifier];
      if (nil != newPredicate) {
        [predicates addObject:newPredicate];
      }
    }
    return [[NSCompoundPredicate alloc] initWithType:compPred.compoundPredicateType
                                       subpredicates:predicates];
  }
  if ([original isKindOfClass:NSComparisonPredicate.class]) {
    return comparisonModifier((NSComparisonPredicate *)original);
  }
  return original;
}

+ (instancetype)fb_formatSearchPredicate:(NSPredicate *)input
{
  return [self fb_formatSearchPredicate:input forAlertFilter:NO];
}

+ (instancetype)fb_formatSearchPredicate:(NSPredicate *)input
                          forAlertFilter:(BOOL)forAlertFilter
{
  NSExpression *(^format)(NSExpression *) = ^NSExpression *(NSExpression *expression) {
    if (forAlertFilter && expression.expressionType == NSKeyPathExpressionType &&
        [expression.keyPath isEqualToString:@"identifier"]) {
      return expression;
    }
    return [NSExpression fb_wdExpressionWithExpression:expression];
  };
  return [self.class fb_predicateWithPredicate:input
                            comparisonModifier:^NSPredicate *(NSComparisonPredicate *cp) {
    NSExpression *left = format(cp.leftExpression);
    NSExpression *right = format(cp.rightExpression);
    if (forAlertFilter && cp.predicateOperatorType == NSCustomSelectorPredicateOperatorType) {
      [NSException raise:NSInvalidArgumentException format:@"Custom operators are unsupported in alert filters"];
    }
    NSComparisonPredicate *result =
      [NSComparisonPredicate predicateWithLeftExpression:left
                                         rightExpression:right
                                                modifier:cp.comparisonPredicateModifier
                                                    type:cp.predicateOperatorType
                                                 options:cp.options];
    if (forAlertFilter && !FBIsSupportedAlertComparison(result)) {
      [NSException raise:NSInvalidArgumentException format:@"Expected a direct alert attribute comparison"];
    }
    return result;
  }];
}

+ (nullable NSPredicate *)fb_alertPredicateWithFormat:(NSString *)format
{
  if (format.length == 0) {
    return nil;
  }
  @try {
    NSPredicate *raw = [NSPredicate predicateWithFormat:format argumentArray:@[]];
    return [self fb_formatSearchPredicate:raw forAlertFilter:YES];
  } @catch (NSException *exception) {
    [NSException raise:NSInvalidArgumentException format:@"Invalid autoAlertIgnorePredicate: %@", exception.reason];
    return nil;
  }
}

+ (instancetype)fb_snapshotBlockPredicateWithPredicate:(NSPredicate *)input
{
  if ([NSStringFromClass(input.class) isEqualToString:@"NSBlockPredicate"]) {
    return input;
  }

  NSPredicate *wdPredicate = [self.class fb_formatSearchPredicate:input];
  return [NSPredicate predicateWithBlock:^BOOL(id evaluatedObject,
                                               NSDictionary<NSString *,id> * _Nullable bindings) {
    @autoreleasepool {
      FBXCElementSnapshotWrapper *wrappedSnapshot = [FBXCElementSnapshotWrapper ensureWrapped:evaluatedObject];
      return [wdPredicate evaluateWithObject:wrappedSnapshot];
    }
  }];
}


@end

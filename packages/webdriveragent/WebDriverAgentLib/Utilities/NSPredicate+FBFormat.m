/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "NSPredicate+FBFormat.h"

#import "FBElementUtils.h"
#import "NSExpression+FBFormat.h"
#import "FBXCElementSnapshotWrapper+Helpers.h"

static NSDictionary *FBAlertSampleAttributes(void)
{
  static NSDictionary *attributes;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    // Aliases and full names resolve to the same snapshot getter.
    NSMutableDictionary *samples = [NSMutableDictionary dictionary];
    for (NSString *getter in FBElementUtils.wdAttributeNamesMapping.allValues) {
      samples[getter] = [getter hasPrefix:@"isWD"] ? (id)@YES : @"value";
    }
    samples[@"identifier"] = @"alert";
    samples[@"wdIndex"] = @0;
    samples[@"wdMinValue"] = @0;
    samples[@"wdMaxValue"] = @1;
    samples[@"wdRect"] = @{@"x": @0, @"y": @0, @"width": @1, @"height": @1};
    samples[@"wdFrame"] = samples[@"wdNativeFrame"] = [NSValue valueWithCGRect:CGRectZero];
    attributes = samples.copy;
  });
  return attributes;
}

// Only evaluate direct snapshot comparisons. Nested functions and subqueries bypass
// the attribute mapping in fb_formatSearchPredicate: and can fail on every monitor tick.
static void FBValidateAlertOperand(NSExpression *expression)
{
  if (expression.expressionType == NSConstantValueExpressionType ||
      expression.expressionType == NSKeyPathExpressionType) {
    return;
  }
  if (expression.expressionType == NSAggregateExpressionType) {
    for (NSExpression *item in expression.collection) {
      if (item.expressionType != NSConstantValueExpressionType) {
        [NSException raise:NSInvalidArgumentException format:@"Expected a list of constants"];
      }
    }
    return;
  }
  [NSException raise:NSInvalidArgumentException format:@"Expected an alert attribute or a constant"];
}

static void FBValidateAlertPredicate(NSPredicate *predicate)
{
  if ([predicate isKindOfClass:NSCompoundPredicate.class]) {
    // Check each branch independently, even when a trial value would short-circuit it.
    for (NSPredicate *child in ((NSCompoundPredicate *)predicate).subpredicates) {
      FBValidateAlertPredicate(child);
    }
  } else if ([predicate isKindOfClass:NSComparisonPredicate.class]) {
    NSComparisonPredicate *comparison = (NSComparisonPredicate *)predicate;
    FBValidateAlertOperand(comparison.leftExpression);
    FBValidateAlertOperand(comparison.rightExpression);
    [comparison evaluateWithObject:FBAlertSampleAttributes()];
  }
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
  return [self fb_formatSearchPredicate:input allowingSnapshotIdentifier:NO];
}

+ (instancetype)fb_formatSearchPredicate:(NSPredicate *)input
              allowingSnapshotIdentifier:(BOOL)allowIdentifier
{
  NSExpression *(^format)(NSExpression *) = ^NSExpression *(NSExpression *expression) {
    if (allowIdentifier && expression.expressionType == NSKeyPathExpressionType &&
        [expression.keyPath isEqualToString:@"identifier"]) {
      return expression;
    }
    return [NSExpression fb_wdExpressionWithExpression:expression];
  };
  return [self.class fb_predicateWithPredicate:input
                            comparisonModifier:^NSPredicate *(NSComparisonPredicate *cp) {
    NSExpression *left = format(cp.leftExpression);
    NSExpression *right = format(cp.rightExpression);
    return [NSComparisonPredicate predicateWithLeftExpression:left
                                              rightExpression:right
                                                     modifier:cp.comparisonPredicateModifier
                                                         type:cp.predicateOperatorType
                                                      options:cp.options];
  }];
}

+ (nullable NSPredicate *)fb_alertPredicateWithFormat:(NSString *)format
{
  if (format.length == 0) {
    return nil;
  }
  @try {
    NSPredicate *raw = [NSPredicate predicateWithFormat:format argumentArray:@[]];
    NSPredicate *predicate = [self fb_formatSearchPredicate:raw allowingSnapshotIdentifier:YES];
    FBValidateAlertPredicate(predicate);
    return predicate;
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

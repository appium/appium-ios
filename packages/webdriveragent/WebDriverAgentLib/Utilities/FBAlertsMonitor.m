/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlertsMonitor-Private.h"

#import "FBAlertFilter-Private.h"
#import "FBConfiguration.h"
#import "FBLogger.h"
#import "XCUIApplication+FBAlert.h"
#import "XCUIApplication+FBHelpers.h"

static const NSTimeInterval FB_MONTORING_INTERVAL = 2.0;

@interface FBAlertsMonitor()

@property (atomic) BOOL isMonitoring;
@property (nonatomic, weak) NSPredicate *lastFailedPredicate;
@property (nonatomic, weak) NSPredicate *matchedPredicate;
@property (nonatomic, copy) NSString *matchedNativeType;

@end

@implementation FBAlertsMonitor

- (instancetype)init
{
  if ((self = [super init])) {
    _isMonitoring = NO;
    _delegate = nil;
  }
  return self;
}

- (void)enable
{
  if (self.isMonitoring) {
    return;
  }

  self.isMonitoring = YES;
  [self scheduleNextTick];
}

- (void)disable
{
  if (!self.isMonitoring) {
    return;
  }

  self.isMonitoring = NO;
  self.matchedPredicate = nil;
  self.matchedNativeType = nil;
}

- (BOOL)shouldIgnoreAlert:(FBAlert *)alert predicate:(NSPredicate *)predicate
{
  @try {
    // A validated type comparison depends only on the native type seen during detection.
    // Other attributes may change in place. Safari dialogs use an inner snapshot.
    NSString *nativeType = nil;
    if ([predicate isKindOfClass:NSComparisonPredicate.class] &&
        [((NSComparisonPredicate *)predicate).leftExpression.keyPath isEqualToString:@"wdType"]) {
      nativeType = alert.fb_nativeAlertType;
      if (self.matchedPredicate == predicate && [nativeType isEqualToString:self.matchedNativeType]) {
        return YES;
      }
    }
    BOOL matches = [alert matchesPredicate:predicate];
    if (matches && nil != nativeType) {
      self.matchedPredicate = predicate;
      self.matchedNativeType = nativeType;
    }
    return matches;
  } @catch (NSException *exception) {
    if (self.lastFailedPredicate != predicate) {
      self.lastFailedPredicate = predicate;
      [FBLogger logFmt:@"Cannot evaluate autoAlertIgnorePredicate, continuing automatic alert handling: %@",
                       exception.reason];
    }
    return NO;
  }
}

- (void)pollAlerts:(NSArray<FBAlert *> *)alerts limitedAccessAlert:(FBAlert * _Nullable (^)(void))fallback
{
  id<FBAlertsMonitorDelegate> delegate = self.delegate;
  NSPredicate *ignorePredicate = FBConfiguration.sharedInstance.autoAlertIgnorePredicate;
  // Resolve the limited-access fallback only if no active app notified the delegate.
  for (NSUInteger index = 0; index <= alerts.count; index++) {
    @try {
      FBAlert *alert = index < alerts.count ? alerts[index] : fallback();
      if (!alert.isPresent || (nil != ignorePredicate && [self shouldIgnoreAlert:alert predicate:ignorePredicate])) {
        continue;
      }
      [delegate didDetectAlert:alert];
      return;
    } @catch (NSException *e) {
      [FBLogger logFmt:@"Got an unexpected exception while monitoring alerts: %@\n%@", e.reason, e.callStackSymbols];
    }
  }
}

- (void)scheduleNextTick
{
  if (!self.isMonitoring) {
    return;
  }

  dispatch_time_t delta = (int64_t)(FB_MONTORING_INTERVAL * NSEC_PER_SEC);

  if (nil == self.delegate) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delta), dispatch_get_main_queue(), ^{
      [self scheduleNextTick];
    });
    return;
  }

  dispatch_async(dispatch_get_main_queue(), ^{
    // FBAlert resolves its element lazily, only when isPresent is queried.
    NSMutableArray<FBAlert *> *alerts = [NSMutableArray array];
    for (XCUIApplication *app in XCUIApplication.fb_activeApplications) {
      [alerts addObject:[FBAlert alertWithApplication:app]];
    }
    [self pollAlerts:alerts limitedAccessAlert:^FBAlert *{
      XCUIApplication *prompt = XCUIApplication.fb_limitedAccessPromptApplication;
      return nil == prompt ? nil : [FBAlert alertWithApplication:prompt];
    }];

    if (self.isMonitoring) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delta), dispatch_get_main_queue(), ^{
        [self scheduleNextTick];
      });
    }
  });
}

@end

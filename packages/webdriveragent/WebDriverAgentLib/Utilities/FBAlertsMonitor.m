/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBAlertsMonitor-Private.h"

#import "FBAlert-Private.h"
#import "FBAlertFilter.h"
#import "FBLogger.h"
#import "XCUIApplication+FBAlert.h"
#import "XCUIApplication+FBHelpers.h"

static const NSTimeInterval FB_MONTORING_INTERVAL = 2.0;

@interface FBAlertsMonitor()

@property (atomic) BOOL isMonitoring;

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
}

- (void)pollAlerts:(NSArray<FBAlert *> *)alerts limitedAccessAlert:(FBAlert * _Nullable (^)(void))fallback
{
  id<FBAlertsMonitorDelegate> delegate = self.delegate;
  FBAlertFilter *filter = self.filterProvider ? self.filterProvider() : nil;
  // Resolve the limited-access fallback only if no active app notified the delegate.
  for (NSUInteger index = 0; index <= alerts.count; index++) {
    @try {
      FBAlert *alert = index < alerts.count ? alerts[index] : fallback();
      if (!alert.isPresent || [filter shouldIgnoreAlert:alert]) {
        continue;
      }
      [delegate didDetectAlert:alert];
      return;
    } @catch (NSException *e) {
      [FBLogger logFmt:@"Got an unexpected exception while monitoring alerts: %@\n%@", e.reason, e.callStackSymbols];
    }
  }
}

- (void)pollSystemApplication:(XCUIApplication *)systemApp
           activeApplications:(NSArray<XCUIApplication *> *)apps
     limitedAccessApplication:(XCUIApplication * _Nullable (^)(void))fallback
{
  // Keep SpringBoard first, even when it is also listed as an active app.
  NSMutableArray<FBAlert *> *alerts = [NSMutableArray arrayWithObject:[FBAlert alertScopedToApplication:systemApp]];
  for (XCUIApplication *app in apps) {
    if (![systemApp fb_isSameAppAs:app]) {
      [alerts addObject:[FBAlert alertScopedToApplication:app]];
    }
  }
  [self pollAlerts:alerts limitedAccessAlert:^FBAlert *{
    XCUIApplication *prompt = fallback();
    if (nil == prompt || [systemApp fb_isSameAppAs:prompt]) {
      return nil;
    }
    for (XCUIApplication *app in apps) {
      if ([app fb_isSameAppAs:prompt]) {
        return nil;
      }
    }
    return [FBAlert alertScopedToApplication:prompt];
  }];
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
    [self pollSystemApplication:XCUIApplication.fb_systemApplication
             activeApplications:XCUIApplication.fb_activeApplications
       limitedAccessApplication:^XCUIApplication *{
      return XCUIApplication.fb_limitedAccessPromptApplication;
    }];

    if (self.isMonitoring) {
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, delta), dispatch_get_main_queue(), ^{
        [self scheduleNextTick];
      });
    }
  });
}

@end

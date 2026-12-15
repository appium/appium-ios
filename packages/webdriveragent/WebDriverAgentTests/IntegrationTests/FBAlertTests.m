/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import <WebDriverAgentLib/FBAlert.h>
#import <XCTest/XCTest.h>

#import "FBConfiguration.h"
#import "FBElementCache.h"
#import "FBExceptions.h"
#import "FBIntegrationTestCase.h"
#import "FBTestMacros.h"
#import "FBMacros.h"
#import "XCUIApplication+FBHelpers.h"
#import "XCUIElement+FBFind.h"

#import "FBElementCommands.h"
#import "FBRouteRequest-Private.h"
#import "FBResponsePayload.h"
#import "FBSession.h"
#import "FBSettings.h"
#import "FBSettingsHandler.h"
#import "RouteResponse.h"

@interface FBElementCommands (FBModalScrollTesting)
+ (id<FBResponsePayload>)handleScroll:(FBRouteRequest *)request;
@end

@interface FBAlertTests : FBIntegrationTestCase
@end

@implementation FBAlertTests

- (void)skipIfUnsupported
{
  // The system asks for notification permission only once per simulator, so a retry of a missed
  // prompt can never pass; it also cost ~5 min of retries on the iOS 27 CI runners.
  XCTSkipIf(FBIntegrationTestCase.isRunningInCI && [NSStringFromSelector(self.invocation.selector)
                                                    isEqualToString:@"testNotificationAlert"],
            @"The one-time notification prompt is unreliable on fresh CI simulators");
}

- (void)setUp
{
  [super setUp];
  if (self.invocation.selector == @selector(testMonitorHandlesLocationPromptOverIgnoredSheet)) {
    self.testedApplication.launchEnvironment = @{@"FBRequestLocationOverSheet": @"1"};
  }
  [self resetPermissions];
  [self launchApplication];
  [self goToAlertsPage];
  [FBConfiguration.sharedInstance disableApplicationUIInterruptionsHandling];
}

- (void)resetPermissions
{
  if (@available(iOS 13.4, *)) {
    NSArray* resources = @[
      @(XCUIProtectedResourceContacts),
      @(XCUIProtectedResourceCalendar),
      @(XCUIProtectedResourceReminders),
      @(XCUIProtectedResourcePhotos),
      @(XCUIProtectedResourceMicrophone),
      @(XCUIProtectedResourceCamera),
      @(XCUIProtectedResourceMediaLibrary),
      @(XCUIProtectedResourceLocation),
    ];
    for (NSNumber *resource in resources) {
      [self.testedApplication resetAuthorizationStatusForResource:(XCUIProtectedResource)[resource unsignedLongValue]];
    }
  }
}

- (void)tearDown
{
  [self clearAlert];
  [super tearDown];
}

- (void)showApplicationAlert
{
  [self.testedApplication.buttons[FBShowAlertButtonName] tap];
  FBAssertWaitTillBecomesTrue(self.testedApplication.alerts.count != 0);
}

- (void)showApplicationSheet
{
  [self.testedApplication.buttons[FBShowSheetAlertButtonName] tap];
  FBAssertWaitTillBecomesTrue(self.testedApplication.sheets.count != 0);
}

- (void)assertAlertHierarchyIncludesPresenter:(BOOL)includesPresenter
{
  XCUIApplication *app = self.testedApplication;
  XCTAssertEqual([app fb_descendantsMatchingIdentifier:FBShowAlertButtonName shouldReturnAfterFirstMatch:NO].count > 0,
                 includesPresenter);
  XCTAssertGreaterThan([app fb_descendantsMatchingIdentifier:@"Will do" shouldReturnAfterFirstMatch:NO].count, 0u);
  NSString *source = app.fb_xmlRepresentation;
  XCTAssertTrue([source containsString:@"Will do"]);
  XCTAssertEqual([source containsString:FBShowAlertButtonName], includesPresenter);
}

- (void)testExcludeNonModalElements
{
  FBConfiguration *config = FBConfiguration.sharedInstance;
  [self showApplicationAlert];
  @try {
    XCTAssertFalse(config.excludeNonModalElements);
    [self assertAlertHierarchyIncludesPresenter:YES];
    config.excludeNonModalElements = YES;
    [self assertAlertHierarchyIncludesPresenter:NO];
    config.includeHittableInPageSource = YES;
    [self assertAlertHierarchyIncludesPresenter:NO];
    config.excludeNonModalElements = NO;
    [self assertAlertHierarchyIncludesPresenter:YES];
    config.includeHittableInPageSource = NO;
    [self assertAlertHierarchyIncludesPresenter:YES];
    config.excludeNonModalElements = YES;
    [config resetSessionSettings];
    XCTAssertFalse(config.excludeNonModalElements);
    [self assertAlertHierarchyIncludesPresenter:YES];
  } @finally {
    config.includeHittableInPageSource = NO;
    config.excludeNonModalElements = NO;
  }
}

- (void)testCachedWindowLookupUsesCurrentModalSetting
{
  [self showApplicationAlert];
  XCUIApplication *app = self.testedApplication;
  FBElementCache *cache = [FBElementCache new];
  NSString *(^cacheWindow)(void) = ^{
    XCUIElement *window = [app fb_descendantsMatchingClassName:@"XCUIElementTypeWindow" shouldReturnAfterFirstMatch:YES].firstObject;
    return [cache storeElement:window];
  };
  NSArray *(^findInWindow)(NSString *, NSString *) = ^(NSString *uid, NSString *name) {
    return [[cache searchScopeForUUID:uid] fb_descendantsMatchingIdentifier:name shouldReturnAfterFirstMatch:NO];
  };
  FBConfiguration *config = FBConfiguration.sharedInstance;
  NSString *uid = cacheWindow();
  XCTAssertGreaterThan(findInWindow(uid, FBShowAlertButtonName).count, 0u);
  @try {
    config.excludeNonModalElements = YES;
    XCTAssertEqual(findInWindow(uid, FBShowAlertButtonName).count, 0u);
    XCTAssertGreaterThan(findInWindow(uid, @"Will do").count, 0u);
    XCUIElement *modalScope = [cache searchScopeForUUID:uid];
    XCTAssertEqualObjects([cache storeElement:modalScope], uid);
    XCTAssertEqual([cache searchScopeForUUID:uid], modalScope);
    NSString *appUid = [cache storeElement:app];
    XCTAssertNotNil(appUid);
    NSString *modalUid = cacheWindow();
    XCTAssertEqualObjects(modalUid, uid);
    config.excludeNonModalElements = NO;
    XCTAssertEqualObjects([cache storeElement:app], appUid);
    XCTAssertEqual([cache searchScopeForUUID:appUid], app);
    XCUIElement *pruned = [cache elementForUUID:modalUid];
    XCTAssertGreaterThan(findInWindow(modalUid, FBShowAlertButtonName).count, 0u);
    XCUIElement *rebound = [cache elementForUUID:modalUid];
    XCTAssertNotEqual(pruned, rebound);
    XCTAssertEqual([cache searchScopeForUUID:modalUid], rebound);

    // Storing the original, pruned instance again must also honor the current policy.
    XCTAssertEqualObjects([cache storeElement:pruned], modalUid);
    XCTAssertGreaterThan(findInWindow(modalUid, FBShowAlertButtonName).count, 0u);
    XCTAssertEqual([cache searchScopeForUUID:modalUid], [cache elementForUUID:modalUid]);
  } @finally {
    config.excludeNonModalElements = NO;
  }
}

- (void)testMissingModalSearchScopeIsEvicted
{
  [self showApplicationAlert];
  FBConfiguration *config = FBConfiguration.sharedInstance;
  config.excludeNonModalElements = YES;
  @try {
    XCUIElement *dismiss = [self.testedApplication fb_descendantsMatchingIdentifier:@"Will do"
                                                         shouldReturnAfterFirstMatch:YES].firstObject;
    FBElementCache *cache = [FBElementCache new];
    NSString *uid = [cache storeElement:dismiss];
    [dismiss tap];
    FBAssertWaitTillBecomesTrue(self.testedApplication.alerts.count == 0);
    config.excludeNonModalElements = NO;
    XCTAssertThrowsSpecificNamed([cache searchScopeForUUID:uid], NSException, FBStaleElementException);
    XCTAssertFalse([cache hasElementWithUUID:uid]);
    XCTAssertThrowsSpecificNamed([cache storeElement:dismiss], NSException, FBStaleElementException);
    XCTAssertFalse([cache hasElementWithUUID:uid]);
  } @finally {
    config.excludeNonModalElements = NO;
  }
}

- (void)testScopedScrollHonorsModalSetting
{
  [self showApplicationAlert];
  FBSession *session = [FBSession initWithApplication:nil];
  FBConfiguration *config = FBConfiguration.sharedInstance;
  XCUIElement *window = self.testedApplication.windows.firstMatch;
  @try {
    config.excludeNonModalElements = YES;
    NSString *uid = [session.elementCache storeElement:window];
    for (NSDictionary *arguments in @[@{@"name": FBShowAlertButtonName},
                                      @{@"predicateString": @"label == 'Create App Alert'"}]) {
      FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"/wda/element/scroll"]
                                                         parameters:@{@"uuid": uid}
                                                          arguments:arguments];
      request.session = session;
      RouteResponse *response = [RouteResponse new];
      [[FBElementCommands handleScroll:request] dispatchWithResponse:response];
      NSDictionary *json = [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
      XCTAssertEqualObjects(json[@"value"][@"error"], @"no such element");
    }
  } @finally {
    config.excludeNonModalElements = NO;
    [session kill];
  }
}

- (void)testCoveredElementIsStaleForActions
{
  [self assertCoveredElementIsStaleWithPruningAtLookup:YES];
}

- (void)testCoveredElementIsStaleAfterEnablingPruning
{
  [self assertCoveredElementIsStaleWithPruningAtLookup:NO];
}

- (void)assertCoveredElementIsStaleWithPruningAtLookup:(BOOL)pruned
{
  FBConfiguration *config = FBConfiguration.sharedInstance;
  config.excludeNonModalElements = pruned;
  @try {
    XCUIApplication *app = self.testedApplication;
    XCUIElement *button = [app fb_descendantsMatchingIdentifier:FBShowAlertButtonName shouldReturnAfterFirstMatch:YES].firstObject;
    FBElementCache *cache = [FBElementCache new];
    NSString *uid = [cache storeElement:button];
    XCTAssertNotNil(uid);
    [button tap];
    FBAssertWaitTillBecomesTrue(app.alerts.count != 0);
    XCUIElement *dismiss = [app fb_descendantsMatchingIdentifier:@"Will do" shouldReturnAfterFirstMatch:YES].firstObject;
    NSString *dismissUid = [cache storeElement:dismiss];
    config.excludeNonModalElements = YES;
    XCTAssertThrowsSpecificNamed([cache elementForUUID:uid checkStaleness:YES], NSException, FBStaleElementException);
    XCTAssertFalse([cache hasElementWithUUID:uid]);
    [[cache elementForUUID:dismissUid checkStaleness:YES] tap];
    FBAssertWaitTillBecomesTrue(app.alerts.count == 0);
    XCTAssertGreaterThan([app fb_descendantsMatchingIdentifier:FBShowAlertButtonName shouldReturnAfterFirstMatch:NO].count, 0u);
  } @finally {
    config.excludeNonModalElements = NO;
  }
}

- (void)testAlertPresence
{
  XCTAssertFalse([FBAlert alertWithApplication:self.testedApplication].isPresent);
  [self showApplicationAlert];
  XCTAssertTrue([FBAlert alertWithApplication:self.testedApplication].isPresent);
}

- (void)checkSheetWithIgnorePredicate:(NSString *)predicate
                    autoClickSelector:(NSString *)selector
                        expectIgnored:(BOOL)ignored
{
  XCTSkipIf(UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPhone,
            @"The sheet fixture is a popover on iPad");
  [self showApplicationSheet];

  FBConfiguration *config = FBConfiguration.sharedInstance;
  NSString *oldSelector = config.autoClickAlertSelector;
  NSString *oldPredicate = config.autoAlertIgnorePredicateString;
  FBSession *session = [FBSession initWithApplication:nil];
  @try {
    config.autoClickAlertSelector = @"";
    XCTAssertNil([FBSettingsHandler applySettings:@{FB_SETTING_AUTO_ALERT_IGNORE_PREDICATE: predicate}
                                       toSession:session]);
    FBAlert *sheet = [FBAlert alertWithApplication:self.testedApplication];
    XCTAssertTrue(sheet.isPresent);
    if (predicate.length > 0) {
      XCTAssertEqual([sheet matchesPredicate:config.autoAlertIgnorePredicate], ignored);
    }
    if (selector.length > 0) {
      // No default action here, so only a successful selector click can close the sheet.
      XCTAssertNil([FBSettingsHandler applySettings:@{FB_SETTING_AUTO_CLICK_ALERT_SELECTOR: selector}
                                         toSession:session]);
    } else {
      session.defaultAlertAction = @"accept";
      [session enableAlertsMonitor];
    }

    if (ignored) {
      // Start the delay behind the first poll, then allow the next two-second tick to run.
      XCTestExpectation *poll = [[XCTestExpectation alloc] initWithDescription:@"Second alert monitor poll"];
      dispatch_async(dispatch_get_main_queue(), ^{
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
          [poll fulfill];
        });
      });
      XCTAssertEqual([XCTWaiter waitForExpectations:@[poll] timeout:15], XCTWaiterResultCompleted);
      XCTAssertTrue(self.testedApplication.sheets[@"Magic Sheet"].exists);
      [session disableAlertsMonitor];
      XCTAssertNoThrow([[FBAlert alertWithApplication:self.testedApplication] accept]);
    }
    FBAssertWaitTillBecomesTrue(self.testedApplication.sheets.count == 0);
  } @finally {
    [session kill];
    config.autoClickAlertSelector = oldSelector;
    [config configureAutoAlertIgnorePredicate:oldPredicate];
  }
}

- (void)testMonitorHandlesLocationPromptOverIgnoredSheet
{
  XCTSkipIf(UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPhone,
            @"The sheet fixture is a popover on iPad");
  [self.testedApplication.buttons[FBShowSheetAlertButtonName] tap];
  XCUIElement *prompt = self.springboard.alerts.firstMatch;
  XCTAssertTrue([prompt waitForExistenceWithTimeout:10]);
  XCTAssertTrue([[FBAlert alertWithApplication:self.testedApplication].text containsString:@"Yo Yo"]);

  FBConfiguration *config = FBConfiguration.sharedInstance;
  NSString *oldSelector = config.autoClickAlertSelector;
  NSString *oldPredicate = config.autoAlertIgnorePredicateString;
  FBSession *session = [FBSession initWithApplication:nil];
  @try {
    config.autoClickAlertSelector = @"";
    [config configureAutoAlertIgnorePredicate:@"type == 'XCUIElementTypeSheet'"];
    session.defaultAlertAction = @"accept";
    [session enableAlertsMonitor];
    FBAssertWaitTillBecomesTrue(!prompt.exists);
    XCTAssertTrue(self.testedApplication.sheets[@"Magic Sheet"].exists);
  } @finally {
    [session kill];
    config.autoClickAlertSelector = oldSelector;
    [config configureAutoAlertIgnorePredicate:oldPredicate];
  }
}

- (void)testMonitorIgnoresMatchingSheet
{
  [self checkSheetWithIgnorePredicate:@"type == 'XCUIElementTypeSheet'" autoClickSelector:@"" expectIgnored:YES];
}

- (void)testMonitorAcceptsSheetWithEmptyPredicate
{
  [self checkSheetWithIgnorePredicate:@"" autoClickSelector:@"" expectIgnored:NO];
}

- (void)testMonitorAcceptsSheetWithNonMatchingPredicate
{
  [self checkSheetWithIgnorePredicate:@"type == 'XCUIElementTypeAlert'" autoClickSelector:@"" expectIgnored:NO];
}

- (void)testMonitorClicksSheetWithSelector
{
  [self checkSheetWithIgnorePredicate:@"identifier == 'unrelated'"
                   autoClickSelector:@"**/XCUIElementTypeButton[`label == 'Confirm'`]"
                       expectIgnored:NO];
}

- (void)testIgnorePredicateTakesPrecedenceOverSelector
{
  [self checkSheetWithIgnorePredicate:@"label CONTAINS 'Magic'"
                   autoClickSelector:@"**/XCUIElementTypeButton[1]"
                       expectIgnored:YES];
}

- (void)testIgnorePredicateValidationAndReset
{
  FBSession *session = [FBSession initWithApplication:nil];
  NSString *key = FB_SETTING_AUTO_ALERT_IGNORE_PREDICATE;
  NSString *valid = @"type == 'XCUIElementTypeSheet'";
  NSString *previous = FBConfiguration.sharedInstance.autoAlertIgnorePredicateString;
  @try {
    XCTAssertNil([FBSettingsHandler applySettings:@{key: valid} toSession:session]);
    for (id invalid in @[@"type ==", @"unknownAttribute == 1", @"label > 5", @42]) {
      XCTAssertNotNil([FBSettingsHandler applySettings:@{key: invalid} toSession:session]);
      XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:session][key], valid);
    }
    XCTAssertNil([FBSettingsHandler applySettings:@{key: NSNull.null} toSession:session]);
    XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:session][key], @"");
    XCTAssertNil(FBConfiguration.sharedInstance.autoAlertIgnorePredicate);
  } @finally {
    [session kill];
    [FBConfiguration.sharedInstance configureAutoAlertIgnorePredicate:previous];
  }
}

- (void)testAlertText
{
  XCTAssertNil([FBAlert alertWithApplication:self.testedApplication].text);
  [self showApplicationAlert];
  NSString *text = [FBAlert alertWithApplication:self.testedApplication].text;
  XCTAssertTrue([text containsString:@"Magic"]);
  XCTAssertTrue([text containsString:@"Should read"]);
}

- (void)testAlertLabels
{
  XCTAssertNil([FBAlert alertWithApplication:self.testedApplication].buttonLabels);
  [self showApplicationAlert];
  NSArray *labels = [FBAlert alertWithApplication:self.testedApplication].buttonLabels;
  XCTAssertNotNil(labels);
  XCTAssertEqual(1, labels.count);
  XCTAssertEqualObjects(@"Will do", labels[0]);
}

- (void)testClickAlertButton
{
  XCTAssertThrows([[FBAlert alertWithApplication:self.testedApplication] clickAlertButton:@"Invalid"]);
  [self showApplicationAlert];
  XCTAssertThrows([[FBAlert alertWithApplication:self.testedApplication] clickAlertButton:@"Invalid"]);
  FBAssertWaitTillBecomesTrue([FBAlert alertWithApplication:self.testedApplication].isPresent);
  XCTAssertNoThrow([[FBAlert alertWithApplication:self.testedApplication] clickAlertButton:@"Will do"]);
  FBAssertWaitTillBecomesTrue(![FBAlert alertWithApplication:self.testedApplication].isPresent);
}

- (void)testAcceptingAlert
{
  [self showApplicationAlert];
  XCTAssertNoThrow([[FBAlert alertWithApplication:self.testedApplication] accept]);
  FBAssertWaitTillBecomesTrue(self.testedApplication.alerts.count == 0);
}

- (void)testAcceptingAlertWithCustomLocator
{
  [self showApplicationAlert];
  FBConfiguration.sharedInstance.acceptAlertButtonSelector = @"**/XCUIElementTypeButton[-1]";
  @try {
    XCTAssertNoThrow([[FBAlert alertWithApplication:self.testedApplication] accept]);
    FBAssertWaitTillBecomesTrue(self.testedApplication.alerts.count == 0);
  } @finally {
    FBConfiguration.sharedInstance.acceptAlertButtonSelector = @"";
  }
}

- (void)testDismissingAlert
{
  [self showApplicationAlert];
  XCTAssertNoThrow([[FBAlert alertWithApplication:self.testedApplication] dismiss]);
  FBAssertWaitTillBecomesTrue(self.testedApplication.alerts.count == 0);
}

- (void)testDismissingAlertWithCustomLocator
{
  [self showApplicationAlert];
  FBConfiguration.sharedInstance.dismissAlertButtonSelector = @"**/XCUIElementTypeButton[-1]";
  @try {
    XCTAssertNoThrow([[FBAlert alertWithApplication:self.testedApplication] dismiss]);
    FBAssertWaitTillBecomesTrue(self.testedApplication.alerts.count == 0);
  } @finally {
    FBConfiguration.sharedInstance.dismissAlertButtonSelector = @"";
  }
}

- (void)testNotificationAlert
{
  XCTAssertNil([FBAlert alertWithApplication:self.testedApplication].text);
  [self.testedApplication.buttons[@"Create Notification Alert"] tap];
  FBAssertWaitTillBecomesTrue([FBAlert alertWithApplication:self.testedApplication].isPresent);

  NSString *text = [FBAlert alertWithApplication:self.testedApplication].text;
  XCTAssertTrue([text containsString:@"Would Like to Send You Notifications"]);
  XCTAssertTrue([text containsString:@"Notifications may include"]);
}

- (void)testCameraRollAlert
{
  XCTAssertNil([FBAlert alertWithApplication:self.testedApplication].text);

  [self.testedApplication.buttons[@"Create Camera Roll Alert"] tap];
  FBAssertWaitTillBecomesTrue([FBAlert alertWithApplication:self.testedApplication].isPresent);
}

- (void)testGPSAccessAlert
{
  XCTAssertNil([FBAlert alertWithApplication:self.testedApplication].text);

  [self.testedApplication.buttons[@"Create GPS access Alert"] tap];
  FBAssertWaitTillBecomesTrue([FBAlert alertWithApplication:self.testedApplication].isPresent);

  NSString *text = [FBAlert alertWithApplication:self.testedApplication].text;
  XCTAssertTrue([text containsString:@"location"]);
  XCTAssertTrue([text containsString:@"Yo Yo"]);
}

@end

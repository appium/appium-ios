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

- (void)testAlertFilterMatchesRawIdentifier
{
  [self showApplicationAlert];
  FBConfiguration *config = FBConfiguration.sharedInstance;
  NSString *previous = config.autoAlertIgnorePredicateString;
  @try {
    FBAlert *alert = [FBAlert alertWithApplication:self.testedApplication];
    [config configureAutoAlertIgnorePredicate:@"identifier == 'Magic'"];
    XCTAssertFalse([alert matchesPredicate:config.autoAlertIgnorePredicate]);
    [config configureAutoAlertIgnorePredicate:@"identifier == 'integration-alert'"];
    XCTAssertTrue([alert matchesPredicate:config.autoAlertIgnorePredicate]);
    XCTAssertNoThrow([alert accept]);
  } @finally {
    [config configureAutoAlertIgnorePredicate:previous];
  }
}

- (void)testMatchingSheetCanStillBeAcceptedManually
{
  XCTSkipIf(UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPhone,
            @"The sheet fixture is a popover on iPad");
  [self showApplicationSheet];
  FBConfiguration *config = FBConfiguration.sharedInstance;
  NSString *previous = config.autoAlertIgnorePredicateString;
  @try {
    [config configureAutoAlertIgnorePredicate:@"type == 'XCUIElementTypeSheet'"];
    FBAlert *sheet = [FBAlert alertWithApplication:self.testedApplication];
    XCTAssertTrue([sheet matchesPredicate:config.autoAlertIgnorePredicate]);
    XCTAssertNoThrow([sheet accept]);
    FBAssertWaitTillBecomesTrue(self.testedApplication.sheets.count == 0);
  } @finally {
    [config configureAutoAlertIgnorePredicate:previous];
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

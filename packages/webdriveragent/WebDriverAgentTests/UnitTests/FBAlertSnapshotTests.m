/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBAlert-Private.h"
#import "FBAlertFilter.h"
#import "FBAlertsMonitor-Private.h"
#import "XCUIApplicationDouble.h"
#import "FBXCElementSnapshot.h"
#import "XCUIElementDouble.h"

@interface FBAlert (SnapshotTests)
- (id<FBXCElementSnapshot>)alertSnapshot;
- (XCUIElement *)alertElementFromApplication:(id<FBXCElementSnapshot> *)snapshotOut;
@end

@interface FBAlertSnapshotElementDouble : XCUIElementDouble
@property (nonatomic) id<FBXCElementSnapshot> cachedSnapshot;
@property (nonatomic) id<FBXCElementSnapshot> customSnapshot;
@property (nonatomic) NSUInteger cachedSnapshotCalls;
@property (nonatomic) NSUInteger customSnapshotCalls;
@end

@implementation FBAlertSnapshotElementDouble
- (id<FBXCElementSnapshot>)fb_cachedSnapshot
{
  self.cachedSnapshotCalls++;
  return self.cachedSnapshot;
}
- (id)fb_customSnapshot
{
  self.customSnapshotCalls++;
  return self.customSnapshot;
}
@end

@interface FBAlertSnapshotDouble : FBAlert
@property (nonatomic) FBAlertSnapshotElementDouble *detectedElement;
@property (nonatomic) id<FBXCElementSnapshot> detectedSnapshot;
@property (nonatomic) NSUInteger detectionCalls;
@end

@implementation FBAlertSnapshotDouble
- (XCUIElement *)alertElementFromApplication:(id<FBXCElementSnapshot> *)snapshotOut
{
  self.detectionCalls++;
  *snapshotOut = self.detectedSnapshot;
  return (XCUIElement *)self.detectedElement;
}
@end

@interface FBAlertLookupApplication : XCUIApplicationDouble
@property (nonatomic, copy) NSString *lookupBundleID;
@property (nonatomic, nullable) XCUIElementDouble *element;
@property (nonatomic, nullable) id<FBXCElementSnapshot> snapshot;
@property (nonatomic) BOOL omitDetectionSnapshot;
@property (nonatomic) BOOL shouldThrow;
@property (nonatomic) NSMutableArray<NSString *> *lookups;
@end

@implementation FBAlertLookupApplication
+ (instancetype)applicationWithBundleID:(NSString *)bundleID lookups:(NSMutableArray<NSString *> *)lookups
{
  FBAlertLookupApplication *app = [self new];
  app.lookupBundleID = bundleID;
  app.lookups = lookups;
  return app;
}
- (NSString *)bundleID
{
  return self.lookupBundleID;
}
- (BOOL)fb_isSameAppAs:(id)app
{
  if (nil == app) {
    return NO;
  }
  return self == app || [self.bundleID isEqualToString:[app bundleID]];
}
- (XCUIElement *)fb_alertElementWithSnapshot:(id<FBXCElementSnapshot> *)snapshotOut
{
  [self.lookups addObject:self.bundleID];
  if (self.shouldThrow) {
    @throw [NSException exceptionWithName:@"AlertLookupFailure" reason:@"Simulated lookup failure" userInfo:nil];
  }
  if (!self.omitDetectionSnapshot && NULL != snapshotOut) {
    *snapshotOut = self.snapshot ?: (id)self.element;
  }
  return (id)self.element;
}
@end

static XCUIApplication *FBTestSystemApplication;
static FBAlertApplicationProvider FBTestLimitedAccessProvider;

@interface FBCandidateLookupAlertDouble : FBAlert
@end

@implementation FBCandidateLookupAlertDouble
+ (void)enumerateCandidateAlertsForApplications:(NSArray<XCUIApplication *> *)applications
                                     usingBlock:(FBAlertCandidateHandler)block
{
  [self enumerateCandidateAlertsWithSystemApplication:FBTestSystemApplication
                                         applications:applications
                             limitedAccessApplication:FBTestLimitedAccessProvider
                                           usingBlock:block];
}
@end

@interface FBAlertSnapshotTests : XCTestCase <FBAlertsMonitorDelegate>
@property (nonatomic, nullable) FBAlert *detectedAlert;
@property (nonatomic) BOOL shouldThrowOnDetect;
@end

@implementation FBAlertSnapshotTests

- (void)setUp
{
  [super setUp];
  self.detectedAlert = nil;
  self.shouldThrowOnDetect = NO;
}

- (void)tearDown
{
  FBTestSystemApplication = nil;
  FBTestLimitedAccessProvider = nil;
  self.detectedAlert = nil;
  self.shouldThrowOnDetect = NO;
  [super tearDown];
}

- (void)didDetectAlert:(FBAlert *)alert
{
  if (self.shouldThrowOnDetect) {
    self.shouldThrowOnDetect = NO;
    @throw [NSException exceptionWithName:@"DelegateFailure" reason:@"Simulated delegate failure" userInfo:nil];
  }
  self.detectedAlert = alert;
}

- (void)pollMonitor:(FBAlertsMonitor *)monitor
  systemApplication:(nullable XCUIApplication *)systemApp
 activeApplications:(NSArray<XCUIApplication *> *)apps
limitedAccessApplication:(nullable FBAlertApplicationProvider)fallback
{
  [monitor pollCandidateAlertsUsingEnumerator:^(FBAlertCandidateHandler handler) {
    [FBAlert enumerateCandidateAlertsWithSystemApplication:systemApp
                                              applications:apps
                                  limitedAccessApplication:fallback
                                                usingBlock:handler];
  }];
}

- (void)testIgnoredSpringBoardSheetDoesNotMaskAppOrLimitedAccessAlert
{
  NSMutableArray<NSString *> *lookups = [NSMutableArray array];
  FBAlertLookupApplication *system = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.springboard"
                                                                               lookups:lookups];
  system.element = [XCUIElementDouble new];
  system.element.elementType = XCUIElementTypeSheet;
  FBAlertLookupApplication *systemDuplicate = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.springboard"
                                                                                        lookups:lookups];
  systemDuplicate.element = system.element;
  FBAlertLookupApplication *app = [FBAlertLookupApplication applicationWithBundleID:@"test.app" lookups:lookups];
  app.element = [XCUIElementDouble new];
  app.element.elementType = XCUIElementTypeAlert;
  FBAlertLookupApplication *prompt = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.ContactsUI.LimitedAccessPromptView"
                                                                               lookups:lookups];
  prompt.element = [XCUIElementDouble new];
  prompt.element.elementType = XCUIElementTypeAlert;

  FBAlertsMonitor *monitor = [FBAlertsMonitor new];
  monitor.delegate = self;
  FBAlertFilter *filter = [FBAlertFilter filterWithFormat:@"type == 'XCUIElementTypeSheet'" error:NULL];
  monitor.filterProvider = ^{ return filter; };

  [self pollMonitor:monitor
  systemApplication:(id)system
 activeApplications:@[(id)app, (id)systemDuplicate]
limitedAccessApplication:^XCUIApplication *(void) {
    XCTFail(@"An eligible app alert should stop the search");
    return nil;
  }];
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertEqualObjects(self.detectedAlert.fb_nativeAlertType, @"XCUIElementTypeAlert");
  XCTAssertEqual(self.detectedAlert.alertSnapshot, (id)app.element);

  // SpringBoard listed first in activeApplications must still be queried only once.
  self.detectedAlert = nil;
  [lookups removeAllObjects];
  [self pollMonitor:monitor
  systemApplication:(id)system
 activeApplications:@[(id)systemDuplicate, (id)app]
limitedAccessApplication:^XCUIApplication *(void) {
    XCTFail(@"An eligible app alert should stop the search");
    return nil;
  }];
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertEqualObjects(self.detectedAlert.fb_nativeAlertType, @"XCUIElementTypeAlert");
  XCTAssertEqual(self.detectedAlert.alertSnapshot, (id)app.element);

  // When only SpringBoard has an ignored sheet, fall back lazily to the limited-access prompt.
  self.detectedAlert = nil;
  [lookups removeAllObjects];
  [self pollMonitor:monitor
  systemApplication:(id)system
 activeApplications:@[(id)systemDuplicate]
limitedAccessApplication:^XCUIApplication *(void) {
    return (id)prompt;
  }];
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"com.apple.ContactsUI.LimitedAccessPromptView"]));
  XCTAssertEqualObjects(self.detectedAlert.fb_nativeAlertType, @"XCUIElementTypeAlert");
  XCTAssertEqual(self.detectedAlert.alertSnapshot, (id)prompt.element);

  // A limited-access fallback that matches an already-checked app must not be queried again.
  self.detectedAlert = nil;
  [lookups removeAllObjects];
  FBAlertLookupApplication *emptyApp = [FBAlertLookupApplication applicationWithBundleID:@"test.app" lookups:lookups];
  FBAlertLookupApplication *emptyAppCopy = [FBAlertLookupApplication applicationWithBundleID:@"test.app" lookups:lookups];
  [self pollMonitor:monitor
  systemApplication:(id)system
 activeApplications:@[(id)emptyApp, (id)emptyAppCopy]
limitedAccessApplication:^XCUIApplication *(void) {
    return (id)emptyAppCopy;
  }];
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertNil(self.detectedAlert);
}

- (void)testCandidateEnumerationPreservesOrderDeduplicationAndLazySnapshots
{
  NSMutableArray<NSString *> *lookups = [NSMutableArray array];
  FBAlertLookupApplication *system = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.springboard"
                                                                               lookups:lookups];
  FBAlertLookupApplication *app = [FBAlertLookupApplication applicationWithBundleID:@"test.app" lookups:lookups];
  FBAlertLookupApplication *appDuplicate = [FBAlertLookupApplication applicationWithBundleID:@"test.app"
                                                                                     lookups:lookups];
  FBAlertLookupApplication *prompt = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.ContactsUI.LimitedAccessPromptView"
                                                                               lookups:lookups];
  FBAlertSnapshotElementDouble *promptElement = [FBAlertSnapshotElementDouble new];
  promptElement.elementType = XCUIElementTypeAlert;
  promptElement.cachedSnapshot = (id)[NSObject new];
  prompt.element = promptElement;
  prompt.omitDetectionSnapshot = YES;

  NSMutableArray<FBAlert *> *yielded = [NSMutableArray array];
  [FBAlert enumerateCandidateAlertsWithSystemApplication:(id)system
                                            applications:@[(id)app, (id)system, (id)appDuplicate]
                                limitedAccessApplication:^XCUIApplication *(void) {
    return (id)prompt;
  }
                                              usingBlock:^(FBAlert *alert, BOOL *stop) {
    [yielded addObject:alert];
  }];
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app", @"com.apple.ContactsUI.LimitedAccessPromptView"]));
  XCTAssertEqual(yielded.count, 1u);
  // Checking native type must not eagerly fetch a snapshot when detection did not supply one.
  XCTAssertEqualObjects(yielded.firstObject.fb_nativeAlertType, @"XCUIElementTypeAlert");
  XCTAssertEqual(promptElement.cachedSnapshotCalls, 0u);
  XCTAssertEqual(yielded.firstObject.alertSnapshot, promptElement.cachedSnapshot);
  XCTAssertEqual(promptElement.cachedSnapshotCalls, 1u);
  XCTAssertEqual(promptElement.customSnapshotCalls, 0u);

  // A nil system application still checks active apps and limited-access fallback.
  [lookups removeAllObjects];
  [yielded removeAllObjects];
  [FBAlert enumerateCandidateAlertsWithSystemApplication:nil
                                            applications:@[(id)app]
                                limitedAccessApplication:^XCUIApplication *(void) {
    return (id)prompt;
  }
                                              usingBlock:^(FBAlert *alert, BOOL *stop) {
    [yielded addObject:alert];
  }];
  XCTAssertEqualObjects(lookups, (@[@"test.app", @"com.apple.ContactsUI.LimitedAccessPromptView"]));
  XCTAssertEqual(yielded.count, 1u);
}

- (void)testCandidateEnumerationAndMonitorRecoverFromCandidateExceptions
{
  NSMutableArray<NSString *> *lookups = [NSMutableArray array];
  FBAlertLookupApplication *system = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.springboard"
                                                                               lookups:lookups];
  system.shouldThrow = YES;
  FBAlertLookupApplication *app = [FBAlertLookupApplication applicationWithBundleID:@"test.app" lookups:lookups];
  app.element = [XCUIElementDouble new];
  app.element.elementType = XCUIElementTypeAlert;

  FBAlertsMonitor *monitor = [FBAlertsMonitor new];
  monitor.delegate = self;
  [self pollMonitor:monitor
  systemApplication:(id)system
 activeApplications:@[(id)app]
limitedAccessApplication:^XCUIApplication *(void) {
    XCTFail(@"Recovering from a SpringBoard exception with an app alert must skip fallback");
    return nil;
  }];
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertEqual(self.detectedAlert.alertSnapshot, (id)app.element);

  // Throwing from limitedAccessApplication must not escape enumeration.
  self.detectedAlert = nil;
  [lookups removeAllObjects];
  app.element = nil;
  XCTAssertNoThrow([self pollMonitor:monitor
                   systemApplication:(id)system
                  activeApplications:@[(id)app]
            limitedAccessApplication:^XCUIApplication *(void) {
    @throw [NSException exceptionWithName:@"FallbackFailure" reason:@"Simulated fallback failure" userInfo:nil];
  }]);
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertNil(self.detectedAlert);

  // Throwing from the monitor delegate on one candidate must allow later candidates to be handled.
  system.shouldThrow = NO;
  system.element = [XCUIElementDouble new];
  system.element.elementType = XCUIElementTypeAlert;
  app.element = [XCUIElementDouble new];
  app.element.elementType = XCUIElementTypeAlert;
  [lookups removeAllObjects];
  self.shouldThrowOnDetect = YES;
  XCTAssertNoThrow([self pollMonitor:monitor
                   systemApplication:(id)system
                  activeApplications:@[(id)app]
            limitedAccessApplication:^XCUIApplication *(void) {
    XCTFail(@"Handling the app alert should stop before fallback");
    return nil;
  }]);
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertEqual(self.detectedAlert.alertSnapshot, (id)app.element);
}

- (void)testManualLookupUsesSharedCandidateOrderAndLazyFallback
{
  NSMutableArray<NSString *> *lookups = [NSMutableArray array];
  FBAlertLookupApplication *system = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.springboard"
                                                                               lookups:lookups];
  FBAlertLookupApplication *app = [FBAlertLookupApplication applicationWithBundleID:@"test.app" lookups:lookups];
  FBAlertLookupApplication *prompt = [FBAlertLookupApplication applicationWithBundleID:@"com.apple.ContactsUI.LimitedAccessPromptView"
                                                                               lookups:lookups];
  FBTestSystemApplication = (id)system;

  // SpringBoard alert wins without querying the app or limited-access prompt.
  system.element = [XCUIElementDouble new];
  system.element.elementType = XCUIElementTypeAlert;
  app.element = [XCUIElementDouble new];
  app.element.elementType = XCUIElementTypeAlert;
  FBTestLimitedAccessProvider = ^XCUIApplication *(void) {
    XCTFail(@"Manual lookup must not resolve limited-access prompt when SpringBoard has an alert");
    return nil;
  };
  FBAlert *manualAlert = [FBCandidateLookupAlertDouble alertWithApplication:(id)app];
  XCTAssertTrue(manualAlert.isPresent);
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard"]));
  XCTAssertEqual(manualAlert.alertSnapshot, (id)system.element);

  // Without a SpringBoard alert, the app alert wins without querying limited-access prompt.
  [lookups removeAllObjects];
  system.element = nil;
  FBTestLimitedAccessProvider = ^XCUIApplication *(void) {
    XCTFail(@"Manual lookup must not resolve limited-access prompt when the app has an alert");
    return nil;
  };
  manualAlert = [FBCandidateLookupAlertDouble alertWithApplication:(id)app];
  XCTAssertTrue(manualAlert.isPresent);
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertEqual(manualAlert.alertSnapshot, (id)app.element);

  // Without SpringBoard or app alerts, manual lookup falls back lazily to the limited-access prompt.
  [lookups removeAllObjects];
  app.element = nil;
  prompt.element = [XCUIElementDouble new];
  prompt.element.elementType = XCUIElementTypeAlert;
  prompt.snapshot = (id)[NSObject new];
  FBTestLimitedAccessProvider = ^XCUIApplication *(void) {
    return (id)prompt;
  };
  manualAlert = [FBCandidateLookupAlertDouble alertWithApplication:(id)app];
  XCTAssertTrue(manualAlert.isPresent);
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app", @"com.apple.ContactsUI.LimitedAccessPromptView"]));
  XCTAssertEqual(manualAlert.alertSnapshot, prompt.snapshot);

  // Manual lookup recovers if SpringBoard throws and still finds the app alert.
  [lookups removeAllObjects];
  system.shouldThrow = YES;
  app.element = [XCUIElementDouble new];
  app.element.elementType = XCUIElementTypeAlert;
  FBTestLimitedAccessProvider = ^XCUIApplication *(void) {
    XCTFail(@"Manual lookup must skip fallback once the app yields an alert");
    return nil;
  };
  manualAlert = [FBCandidateLookupAlertDouble alertWithApplication:(id)app];
  XCTAssertTrue(manualAlert.isPresent);
  XCTAssertEqualObjects(lookups, (@[@"com.apple.springboard", @"test.app"]));
  XCTAssertEqual(manualAlert.alertSnapshot, (id)app.element);
}

- (void)testFirstSnapshotReadPreservesDetectionSnapshot
{
  FBAlertSnapshotDouble *alert = [FBAlertSnapshotDouble new];
  alert.detectedElement = [FBAlertSnapshotElementDouble new];
  // Safari detection returns a scroll view element and a separate dialog snapshot.
  // These opaque identities suffice: snapshot retrieval must not inspect either tree.
  alert.detectedSnapshot = (id)[NSObject new];
  alert.detectedElement.cachedSnapshot = (id)[NSObject new];

  XCTAssertEqual(alert.alertSnapshot, alert.detectedSnapshot);
  XCTAssertEqual(alert.alertSnapshot, alert.detectedSnapshot);
  XCTAssertEqual(alert.detectionCalls, 1u);
  XCTAssertEqual(alert.detectedElement.cachedSnapshotCalls, 0u);
  XCTAssertEqual(alert.detectedElement.customSnapshotCalls, 0u);
}

- (void)testUsesElementCachedSnapshotWhenDetectionDoesNotSupplyOne
{
  FBAlertSnapshotDouble *alert = [FBAlertSnapshotDouble new];
  alert.detectedElement = [FBAlertSnapshotElementDouble new];
  alert.detectedElement.cachedSnapshot = (id)[NSObject new];

  XCTAssertEqual(alert.alertSnapshot, alert.detectedElement.cachedSnapshot);
  XCTAssertEqual(alert.alertSnapshot, alert.detectedElement.cachedSnapshot);
  XCTAssertEqual(alert.detectionCalls, 1u);
  XCTAssertEqual(alert.detectedElement.cachedSnapshotCalls, 1u);
  XCTAssertEqual(alert.detectedElement.customSnapshotCalls, 0u);
}

- (void)testTakesCustomSnapshotOnlyOnceWhenNoCachedSnapshotExists
{
  FBAlertSnapshotDouble *alert = [FBAlertSnapshotDouble new];
  alert.detectedElement = [FBAlertSnapshotElementDouble new];
  alert.detectedElement.customSnapshot = (id)[NSObject new];

  XCTAssertEqual(alert.alertSnapshot, alert.detectedElement.customSnapshot);
  XCTAssertEqual(alert.alertSnapshot, alert.detectedElement.customSnapshot);
  XCTAssertEqual(alert.detectionCalls, 1u);
  XCTAssertEqual(alert.detectedElement.cachedSnapshotCalls, 1u);
  XCTAssertEqual(alert.detectedElement.customSnapshotCalls, 1u);
}

- (void)testCachesMissingAlert
{
  FBAlertSnapshotDouble *alert = [FBAlertSnapshotDouble new];

  XCTAssertNil(alert.alertSnapshot);
  XCTAssertNil(alert.alertSnapshot);
  XCTAssertFalse(alert.isPresent);
  XCTAssertEqual(alert.detectionCalls, 1u);
}

@end

/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBSession.h"
#import "FBSettings.h"
#import "FBSettingsHandler.h"
#import "FBSession-Private.h"
#import "FBExceptions.h"
#import "FBAlertFilter.h"
#import "FBAlert-Private.h"
#import "FBAlertsMonitor-Private.h"
#import "FBCommandStatus.h"
#import "FBConfiguration.h"
#import "FBScreenRecordingContainer.h"
#import "FBScreenRecordingPromise.h"
#import "XCUIApplicationDouble.h"

@interface FBSession (SystemApplicationTests)
- (BOOL)fb_isApplicationSameAsSystemApp:(XCUIApplication *)application timeout:(NSTimeInterval)timeout;
@end

@interface FBSession (AlertTests)
- (void)didDetectAlert:(FBAlert *)alert;
@end

static id (^FBSystemApplicationLookup)(void);

// Run teardown at the exact point where launch has started but the AUT has
// not yet been published. No wall-clock sleeps or simulator launch timing.
@interface FBAUTLaunchApplicationDouble : XCUIApplicationDouble
@property (nonatomic, copy) void (^duringLaunch)(void);
@property (nonatomic, copy) NSArray *launchArguments;
@property (nonatomic, copy) NSDictionary *launchEnvironment;
@property (nonatomic) BOOL didLaunch;
@end

@implementation FBAUTLaunchApplicationDouble
+ (id)fb_systemApplication
{
  return FBSystemApplicationLookup ? FBSystemApplicationLookup() : nil;
}
- (void)launch
{
  self.didLaunch = YES;
  if (self.duringLaunch) {
    self.duringLaunch();
  }
}
- (BOOL)fb_isSameAppAs:(id)application
{
  return self == application;
}
@end

@interface FBAUTTerminationFailureApplicationDouble : FBAUTLaunchApplicationDouble
@property (nonatomic) BOOL didAttemptTermination;
@end

@implementation FBAUTTerminationFailureApplicationDouble
- (void)terminate
{
  self.didAttemptTermination = YES;
  @throw [NSException exceptionWithName:@"TerminationFailure" reason:nil userInfo:nil];
}
@end

@interface FBAUTLaunchSession : FBSession
@property (nonatomic, strong) FBAUTLaunchApplicationDouble *launchApplication;
@end

@implementation FBAUTLaunchSession
- (XCUIApplication *)makeApplicationWithBundleId:(NSString *)bundleIdentifier
{
  return (id)self.launchApplication;
}
@end

// Records the alert actions instead of touching a real alert.
@interface FBRecordingAlertDouble : FBAlert
@property (nonatomic, copy) NSString *snapshotType;
@property (nonatomic) NSUInteger acceptCalls;
@property (nonatomic) NSUInteger dismissCalls;
@property (nonatomic) NSMutableArray<NSString *> *classChains;
@property (nonatomic) BOOL shouldThrow;
@property (nonatomic) BOOL shouldThrowOnMatch;
@property (nonatomic) NSUInteger matchCalls;
@end

@implementation FBRecordingAlertDouble
- (BOOL)isPresent
{
  return nil != self.snapshotType;
}
- (NSString *)fb_nativeAlertType
{
  return self.snapshotType;
}
- (BOOL)matchesPredicate:(NSPredicate *)predicate
{
  self.matchCalls++;
  if (self.shouldThrowOnMatch) {
    [NSException raise:NSInvalidArgumentException format:@"Unexpected snapshot value"];
  }
  return [predicate evaluateWithObject:@{@"wdType": self.snapshotType, @"wdLabel": @"Magic", @"identifier": @"choice",
                                         @"isWDEnabled": @YES, @"isWDSelected": @NO, @"wdValue": @"50"}];
}
- (NSMutableArray<NSString *> *)classChains
{
  if (nil == _classChains) {
    _classChains = [NSMutableArray array];
  }
  return _classChains;
}
- (void)accept
{
  self.acceptCalls++;
  if (self.shouldThrow) {
    @throw [NSException exceptionWithName:@"AlertFailure" reason:nil userInfo:nil];
  }
}
- (void)dismiss
{
  self.dismissCalls++;
  if (self.shouldThrow) {
    @throw [NSException exceptionWithName:@"AlertFailure" reason:nil userInfo:nil];
  }
}
- (void)clickElementMatchingClassChain:(NSString *)classChain
{
  [self.classChains addObject:classChain];
  if (self.shouldThrow) {
    @throw [NSException exceptionWithName:@"AlertFailure" reason:nil userInfo:nil];
  }
}
@end

@interface FBTestScreenRecordingPromise : FBScreenRecordingPromise
@property (nonatomic, strong) NSUUID *testIdentifier;
@property (nonatomic, copy, nullable) id (^onNativePromiseAccess)(void);
- (instancetype)initWithUUID:(NSUUID *)uuid
       onNativePromiseAccess:(nullable id (^)(void))onNativePromiseAccess;
@end

@implementation FBTestScreenRecordingPromise
- (instancetype)initWithUUID:(NSUUID *)uuid
       onNativePromiseAccess:(nullable id (^)(void))onNativePromiseAccess
{
  XCTAttachment *attachment = [XCTAttachment attachmentWithString:@"video"];
  if ((self = [super initWithNativePromise:attachment])) {
    _testIdentifier = uuid;
    _onNativePromiseAccess = [onNativePromiseAccess copy];
  }
  return self;
}

- (NSUUID *)identifier
{
  return self.testIdentifier;
}

- (id)nativePromise
{
  if (self.onNativePromiseAccess) {
    return self.onNativePromiseAccess();
  }
  return [super nativePromise];
}
@end

@interface FBSessionTests : XCTestCase
@property (nonatomic, strong) FBSession *session;
@property (nonatomic, strong) XCUIApplication *testedApplication;
@property (nonatomic) BOOL shouldTerminateAppValue;
@property (nonatomic) BOOL shouldRespectSystemAlertsValue;
@property (nonatomic, copy) NSString *autoClickAlertSelectorValue;
@end

@implementation FBSessionTests

- (void)setUp
{
  [super setUp];
  self.testedApplication = (id)XCUIApplicationDouble.new;
  self.shouldTerminateAppValue = FBConfiguration.sharedInstance.shouldTerminateApp;
  FBConfiguration.sharedInstance.shouldTerminateApp = NO;
  self.shouldRespectSystemAlertsValue = FBConfiguration.sharedInstance.shouldRespectSystemAlerts;
  self.autoClickAlertSelectorValue = FBConfiguration.sharedInstance.autoClickAlertSelector;
  // Keeps -activeApplication from querying the real system application
  FBConfiguration.sharedInstance.shouldRespectSystemAlerts = NO;
  FBConfiguration.sharedInstance.autoClickAlertSelector = nil;
  self.session = [FBSession initWithApplication:self.testedApplication];
}

- (void)tearDown
{
  if ([self.session isKindOfClass:FBAUTLaunchSession.class]) {
    ((FBAUTLaunchSession *)self.session).launchApplication.duringLaunch = nil;
  }
  FBSystemApplicationLookup = nil;
  [FBScreenRecordingContainer.sharedInstance reset];
  [self.session kill];
  FBConfiguration.sharedInstance.shouldTerminateApp = self.shouldTerminateAppValue;
  FBConfiguration.sharedInstance.shouldRespectSystemAlerts = self.shouldRespectSystemAlertsValue;
  FBConfiguration.sharedInstance.autoClickAlertSelector = self.autoClickAlertSelectorValue;
  [super tearDown];
}

- (void)testSessionFetching
{
  FBSession *fetchedSession = [FBSession sessionWithIdentifier:self.session.identifier];
  XCTAssertEqual(self.session, fetchedSession);
}

- (void)testSessionFetchingBadIdentifier
{
  XCTAssertNil([FBSession sessionWithIdentifier:@"FAKE_IDENTIFIER"]);
}

- (void)testSessionCreation
{
  XCTAssertNotNil(self.session.identifier);
  XCTAssertNotNil(self.session.elementCache);
}

- (void)testActiveSession
{
  XCTAssertEqual(self.session, [FBSession activeSession]);
}

- (void)testActiveSessionIsNilAfterKilling
{
  [self.session kill];
  XCTAssertNil([FBSession activeSession]);
}

- (FBAUTLaunchApplicationDouble *)prepareAUTLaunch
{
  FBAUTLaunchSession *session = [FBAUTLaunchSession new];
  session.identifier = NSUUID.UUID.UUIDString;
  session.launchApplication = [FBAUTLaunchApplicationDouble new];
  [FBSession markSessionActive:session];
  self.session = session;
  return session.launchApplication;
}

- (void)launchAsAUT
{
  [self.session launchApplicationWithBundleId:@"com.facebook.awesome"
                    shouldWaitForQuiescence:nil
                                  arguments:nil
                                environment:nil
                     asApplicationUnderTest:YES];
}

- (void)testCompletedLaunchRegistersAUT
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  XCTAssertNoThrow([self launchAsAUT]);
  XCTAssertEqual([self.session valueForKey:@"testedApplication"], app);
  XCTAssertFalse(app.didTerminate);
}

- (void)testDeletedSessionCleansUpInFlightAUTLaunch
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  FBConfiguration.sharedInstance.shouldTerminateApp = YES;
  FBSession *session = self.session;
  app.duringLaunch = ^{ [session kill]; };
  XCTAssertThrowsSpecificNamed([self launchAsAUT], NSException,
                              FBSessionDoesNotExistException);
  XCTAssertTrue(app.didTerminate);
  XCTAssertNil([self.session valueForKey:@"testedApplication"]);
  XCTAssertNil(FBSession.activeSession);
}

- (void)testTerminationFailurePreservesDeletedSessionErrorAndReleasesClaim
{
  [self prepareAUTLaunch];
  FBAUTTerminationFailureApplicationDouble *app = [FBAUTTerminationFailureApplicationDouble new];
  ((FBAUTLaunchSession *)self.session).launchApplication = app;
  FBConfiguration.sharedInstance.shouldTerminateApp = YES;
  FBSession *session = self.session;
  app.duringLaunch = ^{ [session kill]; };

  XCTAssertThrowsSpecificNamed([self launchAsAUT], NSException, FBSessionDoesNotExistException);
  XCTAssertTrue(app.didAttemptTermination);
  XCTAssertNil([self.session valueForKey:@"testedApplication"]);
  XCTAssertNil(FBSession.activeSession);

  // Creating the next session must succeed even when cleanup termination throws.
  // A leaked generation claim would make this fail with a session creation error.
  FBSession *replacement = nil;
  XCTAssertNoThrow(replacement = [FBSession initWithApplication:nil]);
  XCTAssertNotNil(replacement);
  XCTAssertEqual(FBSession.activeSession, replacement);
  [replacement kill];
}

- (void)testDeletedSessionPreservesAppWhenTerminationIsDisabled
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  FBSession *session = self.session;
  app.duringLaunch = ^{ [session kill]; };
  XCTAssertThrowsSpecificNamed([self launchAsAUT], NSException,
                              FBSessionDoesNotExistException);
  XCTAssertFalse(app.didTerminate);
}

- (void)testAbandonedAUTLaunchDoesNotTerminateReplacementSessionApp
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  FBConfiguration.sharedInstance.shouldTerminateApp = YES;
  FBSession *session = self.session;
  __block FBSession *replacement;
  app.duringLaunch = ^{
    [session kill];
    replacement = [FBSession initWithApplication:(id)app];
  };
  XCTAssertThrowsSpecificNamed([self launchAsAUT], NSException,
                              FBSessionDoesNotExistException);
  XCTAssertFalse(app.didTerminate);
  XCTAssertEqual(FBSession.activeSession, replacement);
  [replacement kill];
}

- (void)testAUTLaunchRejectsAnAlreadyDeletedSession
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  [self.session kill];
  XCTAssertThrowsSpecificNamed([self launchAsAUT], NSException,
                              FBSessionDoesNotExistException);
  XCTAssertFalse(app.didLaunch);
}

- (FBAUTLaunchApplicationDouble *)launchAsAUTWithQuiescence:(NSNumber *)shouldWaitForQuiescence
{
  return (id)[self.session launchApplicationWithBundleId:@"com.facebook.awesome"
                                 shouldWaitForQuiescence:shouldWaitForQuiescence
                                               arguments:nil
                                             environment:nil
                                  asApplicationUnderTest:YES];
}

- (void)testApplicationCanBeLaunchedAsApplicationUnderTest
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  app.state = XCUIApplicationStateRunningForeground;
  XCTAssertEqual([self launchAsAUTWithQuiescence:nil], app);
  XCTAssertEqual(self.session.activeApplication, (id)app);
  // The first app under test waits for quiescence by default
  XCTAssertTrue(app.fb_shouldWaitForQuiescence);

  // Later apps inherit the setting from the app under test
  FBAUTLaunchApplicationDouble *settingsApp = [FBAUTLaunchApplicationDouble new];
  ((FBAUTLaunchSession *)self.session).launchApplication = settingsApp;
  XCUIApplication *launched = [self.session launchApplicationWithBundleId:@"com.apple.Preferences"
                                                  shouldWaitForQuiescence:nil
                                                                arguments:nil
                                                              environment:nil];
  XCTAssertEqual(launched, (id)settingsApp);
  XCTAssertTrue(settingsApp.fb_shouldWaitForQuiescence);
  XCTAssertEqual([self.session valueForKey:@"testedApplication"], app);
}

- (void)testApplicationLaunchedAsApplicationUnderTestRespectsQuiescenceArgument
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  app.state = XCUIApplicationStateRunningForeground;
  app.fb_shouldWaitForQuiescence = YES;
  XCTAssertEqual([self launchAsAUTWithQuiescence:@NO], app);
  XCTAssertEqual(self.session.activeApplication, (id)app);
  XCTAssertFalse(app.fb_shouldWaitForQuiescence);
}

- (void)testCrashOfApplicationLaunchedAsApplicationUnderTestIsDetected
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  app.state = XCUIApplicationStateRunningForeground;
  [self launchAsAUTWithQuiescence:nil];
  XCTAssertEqual(self.session.activeApplication, (id)app);
  app.state = XCUIApplicationStateNotRunning;
  XCTAssertThrowsSpecificNamed(self.session.activeApplication, NSException, FBApplicationCrashedException);
}

- (void)testApplicationIsNotLaunchedAsApplicationUnderTestByDefault
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  // Non-default value proves the launch resets it
  app.fb_shouldWaitForQuiescence = YES;
  [self.session launchApplicationWithBundleId:@"com.facebook.awesome"
                      shouldWaitForQuiescence:nil
                                    arguments:nil
                                  environment:nil];
  XCTAssertTrue(app.didLaunch);
  XCTAssertFalse(app.fb_shouldWaitForQuiescence);
  // No tested application means a stopped app is never reported as crashed
  XCTAssertNil([self.session valueForKey:@"testedApplication"]);
  XCTAssertFalse([[self.session valueForKey:@"isTestedApplicationExpectedToRun"] boolValue]);
}

- (FBAlertsMonitor *)alertMonitor
{
  FBAlertsMonitor *monitor = [FBAlertsMonitor new];
  monitor.delegate = (id<FBAlertsMonitorDelegate>)self.session;
  monitor.filterProvider = ^{ return self.session.alertFilter; };
  return monitor;
}

- (void)pollMonitor:(FBAlertsMonitor *)monitor
             alerts:(NSArray<FBAlert *> *)alerts
 limitedAccessAlert:(nullable FBAlert * _Nullable (^)(void))fallback
{
  [monitor pollCandidateAlertsUsingEnumerator:^(FBAlertCandidateHandler handler) {
    BOOL stop = NO;
    for (FBAlert *alert in alerts) {
      handler(alert, &stop);
      if (stop) {
        return;
      }
    }
    FBAlert *fallbackAlert = fallback ? fallback() : nil;
    if (nil != fallbackAlert) {
      handler(fallbackAlert, &stop);
    }
  }];
}

- (void)testAlertFilterSupportsDirectSnapshotAttributes
{
  FBRecordingAlertDouble *alert = [FBRecordingAlertDouble new];
  alert.snapshotType = @"XCUIElementTypeSheet";
  for (NSString *format in @[@"enabled == true AND selected == false AND value BEGINSWITH '5'",
                             @"identifier == 'choice' OR type IN {'XCUIElementTypeAlert', 'XCUIElementTypeSheet'}"]) {
    FBAlertFilter *filter = [FBAlertFilter filterWithFormat:format error:NULL];
    XCTAssertTrue([filter shouldIgnoreAlert:alert]);
  }
}

- (void)testUnknownAlertAttributeListsOnlySupportedKeys
{
  NSString *error = nil;
  XCTAssertNil([FBAlertFilter filterWithFormat:@"foo == 'x'" error:&error]);
  XCTAssertEqualObjects(error, @"Invalid autoAlertIgnorePredicate: Supported attributes are type, name, label, value, identifier, enabled, selected");
}

- (void)testNonStringAlertFilterUsesInvalidPrefix
{
  NSString *error = nil;
  XCTAssertNil([FBAlertFilter filterWithFormat:@42 error:&error]);
  XCTAssertEqualObjects(error, @"Invalid autoAlertIgnorePredicate: must be a string");
}

- (void)testAlertFilterRejectsConstantLeavesAndExpensiveAttributes
{
  for (NSString *format in @[@"TRUEPREDICATE", @"FALSEPREDICATE", @"label == 'a' AND TRUEPREDICATE",
                             @"NOT (FALSEPREDICATE OR enabled == true)", @"visible == true",
                             @"hittable == true", @"accessible == true", @"wdVisible == true"]) {
    NSString *error = nil;
    XCTAssertNil([FBAlertFilter filterWithFormat:format error:&error], @"%@", format);
    XCTAssertTrue([error hasPrefix:@"Invalid autoAlertIgnorePredicate: "], @"%@: got '%@'", format, error);
  }
}

- (void)testAlertFilterIsScopedToOneSession
{
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"type == 'XCUIElementTypeSheet'" error:NULL];
  XCTAssertNotNil(self.session.alertFilter);
  [self.session kill];
  self.session = [FBSession initWithApplication:self.testedApplication];
  XCTAssertNil(self.session.alertFilter);
  XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:self.session][FB_SETTING_AUTO_ALERT_IGNORE_PREDICATE], @"");
}

- (void)testIgnorePredicateValidationAndClearing
{
  NSString *key = FB_SETTING_AUTO_ALERT_IGNORE_PREDICATE;
  NSString *valid = @"type == 'XCUIElementTypeSheet'";
  XCTAssertNil([FBSettingsHandler applySettings:@{key: valid} toSession:self.session]);
  for (id invalid in @[@"type ==", @"unknownAttribute == 1", @"label > 5", @42,
                       @"label performSelector: 'x'", @"label.length == 3", @"label MATCHES '.*'",
                       @"type == 'XCUIElementTypeSheet' OR label.class.description == 'x'",
                       @"TRUEPREDICATE", @"FALSEPREDICATE", @"label == 'a' AND TRUEPREDICATE",
                       @"visible == true", @"hittable == true", @"accessible == true",
                       @"value > 5", @"enabled CONTAINS 'yes'", @"label == name.length",
                       @"type == 'XCUIElementTypeAlert' OR label > 5",
                       @"FUNCTION(unknown, 'lowercaseString') == 'x'",
                       @"SUBQUERY(unknown, $x, $x == 1).@count > 0"]) {
    FBCommandStatus *status = [FBSettingsHandler applySettings:@{key: invalid} toSession:self.session];
    XCTAssertEqualObjects(status.error, @"invalid argument", @"%@", invalid);
    XCTAssertTrue([status.message hasPrefix:@"Invalid autoAlertIgnorePredicate: "],
                  @"%@: got '%@'", invalid, status.message);
    XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:self.session][key], valid);
  }
  XCTAssertNil([FBSettingsHandler applySettings:@{key: NSNull.null} toSession:self.session]);
  XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:self.session][key], @"");
  XCTAssertNil(self.session.alertFilter);
}

- (void)testElementsCacheOverflowPolicyValidation
{
  NSString *key = FB_SETTING_ELEMENTS_CACHE_OVERFLOW_POLICY;
  FBConfiguration *configuration = FBConfiguration.sharedInstance;
  XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:self.session][key], @"truncate");
  XCTAssertNil([FBSettingsHandler applySettings:@{key: @"THROW"} toSession:self.session]);
  XCTAssertEqual(configuration.elementsCacheOverflowPolicy, FBElementsCacheOverflowPolicyThrow);
  XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:self.session][key], @"throw");
  for (id invalid in @[@"grow", @"", @42, @YES]) {
    FBCommandStatus *status = [FBSettingsHandler applySettings:@{key: invalid} toSession:self.session];
    XCTAssertEqualObjects(status.error, @"invalid argument", @"%@", invalid);
    XCTAssertTrue([status.message containsString:key], @"%@: got '%@'", invalid, status.message);
    XCTAssertEqual(configuration.elementsCacheOverflowPolicy, FBElementsCacheOverflowPolicyThrow, @"%@", invalid);
  }
  XCTAssertNil([FBSettingsHandler applySettings:@{key: @"truncate"} toSession:self.session]);
  XCTAssertEqual(configuration.elementsCacheOverflowPolicy, FBElementsCacheOverflowPolicyTruncate);
  [configuration resetSessionSettings];
}

- (void)testDisableSpindumpsSetting
{
  NSString *key = FB_SETTING_DISABLE_SPINDUMPS;
  NSString *defaultsKey = @"XCTDisableSpindump";
  NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
  FBConfiguration *configuration = FBConfiguration.sharedInstance;
  [configuration resetSessionSettings];
  XCTSkipIf(nil != [defaults objectForKey:defaultsKey], @"%@ is set for the whole simulator", defaultsKey);
  XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:self.session][key], @NO);
  XCTAssertNil([FBSettingsHandler applySettings:@{key: @YES} toSession:self.session]);
  XCTAssertTrue([defaults boolForKey:defaultsKey]);
  XCTAssertEqualObjects([FBSettingsHandler currentSettingsForSession:self.session][key], @YES);
  XCTAssertNil([FBSettingsHandler applySettings:@{key: @NO} toSession:self.session]);
  XCTAssertNil([defaults objectForKey:defaultsKey]);
  XCTAssertNil([FBSettingsHandler applySettings:@{key: @YES} toSession:self.session]);
  [configuration resetSessionSettings];
  XCTAssertNil([defaults objectForKey:defaultsKey]);
}

- (void)testSheetFilterAcrossMonitorPolls
{
  FBAlertsMonitor *monitor = [self alertMonitor];
  self.session.defaultAlertAction = @"accept";
  FBRecordingAlertDouble *sheet = [FBRecordingAlertDouble new];
  sheet.snapshotType = @"XCUIElementTypeSheet";
  FBConfiguration *config = FBConfiguration.sharedInstance;
  void (^poll)(void) = ^{
    [self pollMonitor:monitor alerts:@[sheet] limitedAccessAlert:nil];
  };

  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"type == 'XCUIElementTypeSheet'" error:NULL];
  poll();
  poll();
  XCTAssertEqual(sheet.acceptCalls, 0u);
  XCTAssertEqual(sheet.matchCalls, 1u);
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"type == 'XCUIElementTypeAlert'" error:NULL];
  poll();
  XCTAssertEqual(sheet.acceptCalls, 1u);
  self.session.alertFilter = nil;
  poll();
  XCTAssertEqual(sheet.acceptCalls, 2u);

  NSString *selector = @"**/XCUIElementTypeButton[1]";
  config.autoClickAlertSelector = selector;
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"label CONTAINS 'Magic'" error:NULL];
  poll();
  XCTAssertEqual(sheet.classChains.count, 0u);
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"identifier == 'unrelated'" error:NULL];
  poll();
  XCTAssertEqualObjects(sheet.classChains, @[selector]);
  XCTAssertEqual(sheet.acceptCalls, 2u);
}

- (void)testTypeCacheRechecksChangedTypesAndMutableFilters
{
  FBAlertsMonitor *monitor = [self alertMonitor];
  self.session.defaultAlertAction = @"accept";
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"type == 'XCUIElementTypeSheet'" error:NULL];
  FBRecordingAlertDouble *sheet = [FBRecordingAlertDouble new];
  sheet.snapshotType = @"XCUIElementTypeSheet";
  [self pollMonitor:monitor alerts:@[sheet] limitedAccessAlert:nil];
  FBRecordingAlertDouble *next = [FBRecordingAlertDouble new];
  next.snapshotType = sheet.snapshotType;
  [self pollMonitor:monitor alerts:@[next] limitedAccessAlert:nil];
  XCTAssertEqual(next.matchCalls, 0u);
  XCTAssertEqual(next.acceptCalls, 0u);
  next.snapshotType = @"XCUIElementTypeAlert";
  [self pollMonitor:monitor alerts:@[next] limitedAccessAlert:nil];
  XCTAssertEqual(next.acceptCalls, 1u);
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"label == 'Magic'" error:NULL];
  for (NSUInteger index = 0; index < 2; index++) {
    [self pollMonitor:monitor alerts:@[next] limitedAccessAlert:nil];
  }
  XCTAssertEqual(next.matchCalls, 3u);
  XCTAssertEqual(next.acceptCalls, 1u);
}

- (void)testPredicateFailurePreservesAutomaticHandlingAndRetriesNextPoll
{
  FBAlertsMonitor *monitor = [self alertMonitor];
  self.session.defaultAlertAction = @"accept";
  FBConfiguration *config = FBConfiguration.sharedInstance;
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"type == 'XCUIElementTypeSheet'" error:NULL];
  FBRecordingAlertDouble *sheet = [FBRecordingAlertDouble new];
  sheet.snapshotType = @"XCUIElementTypeSheet";
  sheet.shouldThrowOnMatch = YES;
  void (^poll)(void) = ^{
    [self pollMonitor:monitor alerts:@[sheet] limitedAccessAlert:nil];
  };
  poll();
  XCTAssertEqual(sheet.acceptCalls, 1u);
  NSString *selector = @"**/XCUIElementTypeButton[1]";
  config.autoClickAlertSelector = selector;
  poll();
  XCTAssertEqualObjects(sheet.classChains, @[selector]);
  sheet.shouldThrowOnMatch = NO;
  poll();
  XCTAssertEqualObjects(sheet.classChains, @[selector]);
  XCTAssertEqual(sheet.acceptCalls, 1u);
}

- (void)testIgnoredSheetAllowsOtherAppsAndLimitedAccessFallback
{
  FBAlertsMonitor *monitor = [self alertMonitor];
  self.session.defaultAlertAction = @"accept";
  FBRecordingAlertDouble *sheet = [FBRecordingAlertDouble new];
  sheet.snapshotType = @"XCUIElementTypeSheet";
  FBRecordingAlertDouble *permission = [FBRecordingAlertDouble new];
  permission.snapshotType = @"XCUIElementTypeAlert";
  self.session.alertFilter = [FBAlertFilter filterWithFormat:@"type == 'XCUIElementTypeSheet'" error:NULL];
  [self pollMonitor:monitor alerts:@[sheet, permission] limitedAccessAlert:^FBAlert *(void) {
    XCTFail(@"A handled permission prompt must end the poll");
    return nil;
  }];
  XCTAssertEqual(permission.acceptCalls, 1u);
  [self pollMonitor:monitor alerts:@[sheet] limitedAccessAlert:^FBAlert *(void) {
    return permission;
  }];
  XCTAssertEqual(permission.acceptCalls, 2u);
  [self pollMonitor:monitor alerts:@[sheet] limitedAccessAlert:^FBAlert *(void) {
    return sheet;
  }];
  XCTAssertEqual(sheet.acceptCalls, 0u);
}

- (void)testAutoAcceptsAlert
{
  FBRecordingAlertDouble *alert = [FBRecordingAlertDouble new];
  self.session.defaultAlertAction = @"accept";
  [self.session didDetectAlert:alert];
  XCTAssertEqual(alert.acceptCalls, 1u);
  XCTAssertEqual(alert.dismissCalls, 0u);
  XCTAssertEqual(alert.classChains.count, 0u);
}

- (void)testAutoDismissesAlert
{
  FBRecordingAlertDouble *alert = [FBRecordingAlertDouble new];
  self.session.defaultAlertAction = @"dismiss";
  [self.session didDetectAlert:alert];
  XCTAssertEqual(alert.acceptCalls, 0u);
  XCTAssertEqual(alert.dismissCalls, 1u);
  XCTAssertEqual(alert.classChains.count, 0u);
}

- (void)testAutoClickSelectorTakesPriorityOverDefaultAlertAction
{
  FBRecordingAlertDouble *alert = [FBRecordingAlertDouble new];
  self.session.defaultAlertAction = @"accept";
  FBConfiguration.sharedInstance.autoClickAlertSelector = @"**/XCUIElementTypeButton[`label == \"OK\"`]";
  [self.session didDetectAlert:alert];
  XCTAssertEqualObjects(alert.classChains, @[@"**/XCUIElementTypeButton[`label == \"OK\"`]"]);
  XCTAssertEqual(alert.acceptCalls, 0u);
  XCTAssertEqual(alert.dismissCalls, 0u);
}

- (void)testUnsupportedOrMissingDefaultAlertActionDoesNothing
{
  FBRecordingAlertDouble *alert = [FBRecordingAlertDouble new];
  for (NSString *action in @[@"unsupported", @""]) {
    self.session.defaultAlertAction = action;
    XCTAssertNoThrow([self.session didDetectAlert:alert]);
  }
  self.session.defaultAlertAction = nil;
  XCTAssertNoThrow([self.session didDetectAlert:alert]);
  XCTAssertEqual(alert.acceptCalls, 0u);
  XCTAssertEqual(alert.dismissCalls, 0u);
  XCTAssertEqual(alert.classChains.count, 0u);
}

- (void)testAlertActionFailuresAreNotPropagated
{
  FBRecordingAlertDouble *alert = [FBRecordingAlertDouble new];
  alert.shouldThrow = YES;
  self.session.defaultAlertAction = @"accept";
  XCTAssertNoThrow([self.session didDetectAlert:alert]);
  self.session.defaultAlertAction = @"dismiss";
  XCTAssertNoThrow([self.session didDetectAlert:alert]);
  FBConfiguration.sharedInstance.autoClickAlertSelector = @"**/XCUIElementTypeButton";
  XCTAssertNoThrow([self.session didDetectAlert:alert]);
  XCTAssertEqual(alert.acceptCalls, 1u);
  XCTAssertEqual(alert.dismissCalls, 1u);
  XCTAssertEqual(alert.classChains.count, 1u);
}

- (void)testSystemApplicationCheckUsesSuppliedApplication
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  FBSystemApplicationLookup = ^id { return app; };
  XCTAssertTrue([self.session fb_isApplicationSameAsSystemApp:(id)app timeout:10.]);
  FBSystemApplicationLookup = ^id { return nil; };
  XCTAssertFalse([self.session fb_isApplicationSameAsSystemApp:(id)app timeout:10.]);
}

- (void)testSystemApplicationLookupExceptionSkipsTermination
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  FBConfiguration.sharedInstance.shouldTerminateApp = YES;
  FBSession *session = self.session;
  app.duringLaunch = ^{ [session kill]; };
  FBSystemApplicationLookup = ^id {
    @throw [NSException exceptionWithName:@"LookupFailure" reason:nil userInfo:nil];
  };
  XCTAssertThrowsSpecificNamed([self launchAsAUT], NSException, FBSessionDoesNotExistException);
  XCTAssertFalse(app.didTerminate);
}

- (void)testSystemApplicationLookupTimeoutSkipsTermination
{
  FBAUTLaunchApplicationDouble *app = [self prepareAUTLaunch];
  NSLock *lookupGate = [NSLock new];
  XCTestExpectation *finished = [self expectationWithDescription:@"System application lookup finished"];
  FBSystemApplicationLookup = ^id {
    [lookupGate lock];
    [lookupGate unlock];
    [finished fulfill];
    return nil;
  };
  // Keep the lookup pending until the caller takes the timeout path.
  [lookupGate lock];
  @try {
    XCTAssertTrue([self.session fb_isApplicationSameAsSystemApp:(id)app timeout:0.01]);
  } @finally {
    [lookupGate unlock];
    // The lookup runs on a global queue, which can be slow to schedule it on a loaded CI runner
    [self waitForExpectationsWithTimeout:30. handler:nil];
  }
}

- (void)testScreenRecordingContainerResetClearsStateWhenCleanupThrows
{
  FBScreenRecordingContainer *container = FBScreenRecordingContainer.sharedInstance;
  FBTestScreenRecordingPromise *promise = [[FBTestScreenRecordingPromise alloc] initWithUUID:NSUUID.UUID
                                                                       onNativePromiseAccess:^id{
    @throw [NSException exceptionWithName:@"CleanupFailure" reason:@"Simulated attachment failure" userInfo:nil];
  }];
  [container storeScreenRecordingPromise:promise fps:24 codec:0];

  XCTAssertNoThrow([container reset]);
  XCTAssertNil(container.screenRecordingPromise);
  XCTAssertNil(container.startedAt);
  XCTAssertEqual(container.fps, 0U);
  XCTAssertEqual(container.codec, 0LL);
  XCTAssertNil([container toDictionary]);
}

- (void)testScreenRecordingContainerStateIsClearedDuringCleanup
{
  FBScreenRecordingContainer *container = FBScreenRecordingContainer.sharedInstance;
  __block FBScreenRecordingPromise *promiseDuringCleanup = nil;
  __block NSNumber *startedAtDuringCleanup = nil;
  __block NSDictionary *dictionaryDuringCleanup = nil;
  XCTAttachment *attachment = [XCTAttachment attachmentWithString:@"video"];
  FBTestScreenRecordingPromise *promise = [[FBTestScreenRecordingPromise alloc] initWithUUID:NSUUID.UUID
                                                                       onNativePromiseAccess:^id{
    promiseDuringCleanup = container.screenRecordingPromise;
    startedAtDuringCleanup = container.startedAt;
    dictionaryDuringCleanup = [container toDictionary];
    return attachment;
  }];
  [container storeScreenRecordingPromise:promise fps:24 codec:1];

  [container reset];
  XCTAssertNil(promiseDuringCleanup);
  XCTAssertNil(startedAtDuringCleanup);
  XCTAssertNil(dictionaryDuringCleanup);
}

- (void)testScreenRecordingContainerResetAllowsConcurrentReplacementDuringCleanup
{
  FBScreenRecordingContainer *container = FBScreenRecordingContainer.sharedInstance;
  FBTestScreenRecordingPromise *replacement = [[FBTestScreenRecordingPromise alloc] initWithUUID:NSUUID.UUID
                                                                           onNativePromiseAccess:nil];
  XCTAttachment *attachment = [XCTAttachment attachmentWithString:@"video"];
  FBTestScreenRecordingPromise *initial = [[FBTestScreenRecordingPromise alloc] initWithUUID:NSUUID.UUID
                                                                       onNativePromiseAccess:^id{
    XCTestExpectation *replacementStored = [self expectationWithDescription:@"Replacement stored during cleanup"];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      [container storeScreenRecordingPromise:replacement fps:60 codec:1];
      [replacementStored fulfill];
    });
    [self waitForExpectationsWithTimeout:30. handler:nil];
    return attachment;
  }];
  [container storeScreenRecordingPromise:initial fps:24 codec:0];

  XCTAssertTrue([container resetIfPromiseIs:initial]);
  XCTAssertEqual(container.screenRecordingPromise, replacement);
  XCTAssertEqual(container.fps, 60U);
  XCTAssertEqual(container.codec, 1LL);
  XCTAssertEqualObjects([container toDictionary][@"uuid"], replacement.identifier.UUIDString);
}

- (void)testScreenRecordingContainerStaleResetPreservesActiveRecording
{
  FBScreenRecordingContainer *container = FBScreenRecordingContainer.sharedInstance;
  __block BOOL didRunCleanup = NO;
  XCTAttachment *attachment = [XCTAttachment attachmentWithString:@"video"];
  FBTestScreenRecordingPromise *active = [[FBTestScreenRecordingPromise alloc] initWithUUID:NSUUID.UUID
                                                                      onNativePromiseAccess:^id{
    didRunCleanup = YES;
    return attachment;
  }];
  FBTestScreenRecordingPromise *stale = [[FBTestScreenRecordingPromise alloc] initWithUUID:NSUUID.UUID
                                                                     onNativePromiseAccess:nil];
  [container storeScreenRecordingPromise:active fps:30 codec:1];

  XCTAssertFalse([container resetIfPromiseIs:stale]);
  XCTAssertFalse(didRunCleanup);
  XCTAssertEqual(container.screenRecordingPromise, active);
  XCTAssertEqual(container.fps, 30U);
  XCTAssertEqual(container.codec, 1LL);
}

- (void)testScreenRecordingContainerResetOnEmptyContainer
{
  FBScreenRecordingContainer *container = FBScreenRecordingContainer.sharedInstance;
  [container reset];
  FBTestScreenRecordingPromise *stale = [[FBTestScreenRecordingPromise alloc] initWithUUID:NSUUID.UUID
                                                                     onNativePromiseAccess:nil];

  XCTAssertNil([container toDictionary]);
  XCTAssertNoThrow([container reset]);
  XCTAssertFalse([container resetIfPromiseIs:stale]);
  XCTAssertNil(container.screenRecordingPromise);
  XCTAssertNil(container.startedAt);
}

@end

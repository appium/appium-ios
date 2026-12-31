/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>
#import <unistd.h>

#import "XCUIApplicationMonitor-Protocol.h"
#import "XCUIApplicationProcess.h"

@interface NSObject (FBTerminatedApplicationCleanupTests)
- (id)initWithDevice:(id)device platformServicesProvider:(id)provider;
- (id)applicationProcessForCrashDetectionWithPID:(int)pid;
- (void)retainApplicationProcessUntilCrashHandlingWithPID:(int)pid;
- (id)initWithConnection:(NSXPCConnection *)connection pid:(int)pid remoteInterfaceCapabilities:(id)capabilities;
@end

/** What XCUIApplicationProcess asks its device for when its pid changes */
@interface FBFakeDevice : NSObject
@property (nonatomic) id<XCUIApplicationMonitor> applicationMonitor;
@property (nonatomic, readonly) long long platform;
@property (nonatomic, readonly) id accessibilityInterface;
@end

@implementation FBFakeDevice

- (long long)platform
{
  return 2; // iOS
}

- (id)accessibilityInterface
{
  return self;
}

- (BOOL)cachedAccessibilityLoadedValueForPID:(int)pid
{
  return YES;
}

@end

@interface FBTerminatedApplicationCleanupTests : XCTestCase <NSXPCListenerDelegate>
@property (nonatomic) FBFakeDevice *device;
@end

@implementation FBTerminatedApplicationCleanupTests

- (void)setUp
{
  [super setUp];
  self.device = [FBFakeDevice new];
  self.device.applicationMonitor = [[NSClassFromString(@"XCUIApplicationMonitor") alloc] initWithDevice:(id)self.device
                                                                               platformServicesProvider:nil];
  XCTAssertNotNil(self.device.applicationMonitor);
}

// XCTest would keep all processes until the next test starts, which never happens in WDA. It looks them up by their old
// pid to report the method an application crashed in, so the last ones have to stay.
- (void)testOnlyLastTerminatedApplicationProcessesAreRetained
{
  __weak id weakProcess = nil;
  @autoreleasepool {
    XCUIApplicationProcess *process = [self applicationProcessWithPid:4242];
    weakProcess = process;
    [self resetPidOfProcess:process withState:XCUIApplicationStateNotRunning];
  }
  [self terminateApplicationProcesses:19];
  XCTAssertNotNil(weakProcess);
  @autoreleasepool {
    XCTAssertEqual([(id)self.device.applicationMonitor applicationProcessForCrashDetectionWithPID:4242], weakProcess);
  }
  [self terminateApplicationProcesses:1];
  XCTAssertNil(weakProcess);
}

- (void)testApplicationProcessWithReusedPidIsRetainedAsNew
{
  [self resetPidOfProcess:[self applicationProcessWithPid:4242] withState:XCUIApplicationStateNotRunning];
  [self terminateApplicationProcesses:10];
  XCUIApplicationProcess *process = [self applicationProcessWithPid:4242];
  [self resetPidOfProcess:process withState:XCUIApplicationStateNotRunning];
  [self terminateApplicationProcesses:19];
  XCTAssertEqual([(id)self.device.applicationMonitor applicationProcessForCrashDetectionWithPID:4242], process);
}

- (void)testUnknownPidDoesNotEvictRetainedApplicationProcess
{
  XCUIApplicationProcess *process = [self applicationProcessWithPid:4242];
  [self resetPidOfProcess:process withState:XCUIApplicationStateNotRunning];
  [self terminateApplicationProcesses:19];
  [(id)self.device.applicationMonitor retainApplicationProcessUntilCrashHandlingWithPID:4343];
  XCTAssertEqual([(id)self.device.applicationMonitor applicationProcessForCrashDetectionWithPID:4242], process);
}

// An application that crashed or was killed never goes through -[XCUIApplication terminate].
- (void)testApplicationProcessThatWasNotTerminatedByXCTestIsNotRetained
{
  __weak id weakProcess = nil;
  @autoreleasepool {
    XCUIApplicationProcess *process = [self applicationProcessWithPid:4242];
    weakProcess = process;
    [self.device.applicationMonitor launchRequestedForApplicationProcess:process];
    [self resetPidOfProcess:process withState:XCUIApplicationStateNotRunning];
  }
  [self terminateApplicationProcesses:20];
  XCTAssertNil(weakProcess);
}

// The session and its connection retain each other, and XCTest never invalidates the connection. It also resets the
// pid after a termination that timed out, when the application still runs and its session can be used again.
- (void)testOnlyAutomationSessionOfTerminatedApplicationIsReleased
{
  NSXPCListener *listener = [NSXPCListener anonymousListener];
  listener.delegate = self;
  [listener resume];

  // Use two live pids so the fallback cannot mask a broken immediate cleanup.
  int terminatedPid = getppid();
  __weak id terminated = nil;
  __weak id running = nil;
  @autoreleasepool {
    terminated = [self automationSessionWithListener:listener pid:terminatedPid];
    running = [self automationSessionWithListener:listener pid:getpid()];
    XCTAssertNotNil(terminated);
    XCTAssertNotNil(running);
    [self resetPidOfProcess:[self applicationProcessWithPid:getpid()] withState:XCUIApplicationStateRunningForeground];
    [self resetPidOfProcess:[self applicationProcessWithPid:terminatedPid] withState:XCUIApplicationStateNotRunning];
  }

  NSPredicate *released = [NSPredicate predicateWithBlock:^BOOL(id object, NSDictionary *bindings) {
    return nil == terminated;
  }];
  [self waitForExpectations:@[[[XCTNSPredicateExpectation alloc] initWithPredicate:released object:nil]] timeout:10];
  XCTAssertNotNil(running);

  [[running valueForKey:@"connection"] invalidate];
  [listener invalidate];
}

- (void)testLateAutomationSessionIsInvalidatedAfterProcessReset
{
  // No process can have INT_MAX as its pid. The reset happens before registration.
  [self resetPidOfProcess:[self applicationProcessWithPid:INT_MAX] withState:XCUIApplicationStateNotRunning];
  [self checkOrphanedSessionWithTimeout:NO];
}

- (void)testTimedOutTerminationDoesNotNeedAnotherPidReset
{
  [self checkOrphanedSessionWithTimeout:YES];
}

- (void)testSessionSurvivingFirstCheckIsInvalidatedOnALaterCheck
{
  NSXPCListener *listener = [NSXPCListener anonymousListener];
  listener.delegate = self;
  [listener resume];

  id session = [self automationSessionWithListener:listener pid:getpid()];
  NSXPCConnection *connection = [session valueForKey:@"connection"];
  [self resetPidOfProcess:[self applicationProcessWithPid:getpid()] withState:XCUIApplicationStateRunningForeground];

  // The sweep holds a strong snapshot of all sessions. Wait for the marker to be
  // released so the sweep has finished regardless of the order it visited them in.
  __weak id marker = nil;
  @autoreleasepool {
    marker = [self automationSessionWithListener:listener pid:INT_MAX];
    XCTAssertNotNil(marker);
  }
  NSPredicate *released = [NSPredicate predicateWithBlock:^BOOL(id object, NSDictionary *bindings) {
    return nil == marker;
  }];
  [self waitForExpectations:@[[[XCTNSPredicateExpectation alloc] initWithPredicate:released object:nil]] timeout:12];
  XCTAssertEqual(connection.exportedObject, session);

  // Simulate exit by changing only the pid returned by the session. No new registration
  // or process reset can schedule the next sweep.
  [session setValue:@(INT_MAX) forKey:@"connectionPid"];
  [self waitForConnectionToClear:connection];
  [connection invalidate];
  [listener invalidate];
}

#pragma mark - Helpers

- (void)waitForConnectionToClear:(NSXPCConnection *)connection
{
  XCTAssertNotNil(connection);
  NSPredicate *cleared = [NSPredicate predicateWithBlock:^BOOL(id object, NSDictionary *bindings) {
    return nil == connection.exportedObject;
  }];
  [self waitForExpectations:@[[[XCTNSPredicateExpectation alloc] initWithPredicate:cleared object:nil]] timeout:12];
}

- (void)checkOrphanedSessionWithTimeout:(BOOL)timedOut
{
  NSXPCListener *listener = [NSXPCListener anonymousListener];
  listener.delegate = self;
  [listener resume];

  // A pending check can run as soon as the session registers. Observe the exported object
  // instead of installing an invalidation handler after the fact.
  id orphan = [self automationSessionWithListener:listener pid:INT_MAX];
  NSXPCConnection *connection = [orphan valueForKey:@"connection"];
  if (timedOut) {
    [self resetPidOfProcess:[self applicationProcessWithPid:INT_MAX] withState:XCUIApplicationStateRunningForeground];
  }
  id live = [self automationSessionWithListener:listener pid:getpid()];
  NSXPCConnection *liveConnection = [live valueForKey:@"connection"];
  [self resetPidOfProcess:[self applicationProcessWithPid:getpid()] withState:XCUIApplicationStateRunningForeground];
  [self waitForConnectionToClear:connection];
  XCTAssertNotNil(live);
  XCTAssertEqual(liveConnection.exportedObject, live);
  [connection invalidate];
  [liveConnection invalidate];
  [listener invalidate];
}

// The cleanup keeps the last 20 processes
- (void)terminateApplicationProcesses:(int)count
{
  static int pid = 5000;
  for (int i = 0; i < count; i++) {
    @autoreleasepool {
      [self resetPidOfProcess:[self applicationProcessWithPid:pid++] withState:XCUIApplicationStateNotRunning];
    }
  }
}

- (XCUIApplicationProcess *)applicationProcessWithPid:(int)pid
{
  XCUIApplicationProcess *process = [[NSClassFromString(@"XCUIApplicationProcess") alloc] initWithBundleID:@"com.example"
                                                                                                    device:(id)self.device
                                                                                                  delegate:nil];
  process.processID = pid;
  process.applicationState = XCUIApplicationStateRunningForeground;
  if ([process respondsToSelector:@selector(setShouldContinueMonitoringAfterExit:)]) {
    // XCTest in Xcode 26 only stores processes with this flag, which XCUIApplicationImpl sets for real applications
    process.shouldContinueMonitoringAfterExit = YES;
  }
  [self waitForQueuesOfProcess:process];
  return process;
}

- (void)resetPidOfProcess:(XCUIApplicationProcess *)process withState:(XCUIApplicationState)state
{
  process.applicationState = state;
  process.processID = 0;
  [self waitForQueuesOfProcess:process];
  XCTAssertEqual(0, process.processID);
}

// First the process, whose blocks enqueue others to the monitor
- (void)waitForQueuesOfProcess:(XCUIApplicationProcess *)process
{
  [process processID];
  [(id)self.device.applicationMonitor applicationProcessForCrashDetectionWithPID:1];
}

- (BOOL)listener:(NSXPCListener *)listener shouldAcceptNewConnection:(NSXPCConnection *)newConnection
{
  [newConnection resume];
  return YES;
}

- (id)automationSessionWithListener:(NSXPCListener *)listener pid:(int)pid
{
  NSXPCConnection *connection = [[NSXPCConnection alloc] initWithListenerEndpoint:listener.endpoint];
  id session = [[NSClassFromString(@"XCTRunnerAutomationSession") alloc] initWithConnection:connection
                                                                                        pid:pid
                                                                 remoteInterfaceCapabilities:nil];
  [connection resume];
  return session;
}

@end

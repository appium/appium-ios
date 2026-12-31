/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <Foundation/Foundation.h>
#import <objc/runtime.h>

#import "FBLogger.h"

/**
 XCTest leaves three things behind for applications that terminate. They add up in WDA, which is a single
 test that never ends.

 1. The XCUIApplicationProcess. -[XCUIApplicationMonitor retainApplicationProcessUntilCrashHandlingWithPID:] stores it to
    match a crash report that may follow, and the list is only emptied when the next test starts. The replacement below
    does nothing. The only reader is -crashedProcessInfo:, which without an entry records a plain
    "<process> crashed" failure rather than following the application's crashDetectionSeverity, and
    FBFailureProofTestCase only logs failures. -resetMonitoredApplicationsForCrashes is not called instead, because it is
    main-thread only and also resets crashDetectionSeverity of all applications and the start time of crash observation.

 2. The XCTRunnerAutomationSession and its NSXPCConnection. They retain each other (connection.exportedObject is the
    session), and XCTest never invalidates the connection. Releasing the process object does not help, so the connection
    is invalidated here.

 3. The XCUIApplicationProcess again, if the application was not terminated through XCTest (it crashed or was killed).
    -launchRequestedForApplicationProcess: puts it into launchedApplications. Until the test ends only
    -[XCUIApplication terminate] takes it out, with -terminationTrackedForApplicationProcess:, so the latter is called
    here. The set is only read when a test ends.

 All of this starts when XCTest sets the pid of an application process to 0. It also does so after a termination that
 timed out, when the application may still run and its session be used again. Only the state before that call tells the
 two apart, because -setProcessID: itself sets it to "not running".
 */

@interface NSObject (FBRunnerAutomationSession)
- (int)connectionPid;
- (NSXPCConnection *)connection;
@end

@interface NSObject (FBApplicationMonitor)
- (void)terminationTrackedForApplicationProcess:(id)process;
@end

@interface NSObject (FBApplicationProcess)
- (int)processID;
- (NSUInteger)applicationState;
- (id)device;
- (id)applicationMonitor;
@end

static const NSUInteger FBApplicationStateNotRunning = 1; // XCUIApplicationStateNotRunning

static NSHashTable *automationSessions; // weak, guarded by @synchronized

static void (*original_connectToAutomationSession)(id, SEL, NSXPCConnection *);
static void (*original_setProcessID)(id, SEL, int);

static void FBConnectToAutomationSession(id self, SEL _cmd, NSXPCConnection *connection)
{
  original_connectToAutomationSession(self, _cmd, connection);
  @synchronized (automationSessions) {
    [automationSessions addObject:self];
  }
}

static void FBInvalidateAutomationSessions(int pid)
{
  @autoreleasepool {
    NSArray *sessions;
    @synchronized (automationSessions) {
      sessions = automationSessions.allObjects;
    }
    for (id session in sessions) {
      if ([session connectionPid] == pid) {
        [[session connection] invalidate];
      }
    }
  }
}

static void FBSetProcessID(id self, SEL _cmd, int pid)
{
  int previousPid = [self processID];
  BOOL isGone = 0 == pid && previousPid > 0 && FBApplicationStateNotRunning == [self applicationState];
  original_setProcessID(self, _cmd, pid);
  if (isGone) {
    FBInvalidateAutomationSessions(previousPid);
    [[[self device] applicationMonitor] terminationTrackedForApplicationProcess:self];
  }
}

static void FBRetainApplicationProcessUntilCrashHandling(id self, SEL _cmd, int pid)
{
}

static Method FBFindMethod(Class cls, NSString *name)
{
  Method method = class_getInstanceMethod(cls, NSSelectorFromString(name));
  if (nil == method) {
    [FBLogger logFmt:@"Terminated applications are not cleaned up: could not find method -[%@ %@]", cls, name];
  }
  return method;
}

@interface FBTerminatedApplicationCleanup : NSObject
@end

@implementation FBTerminatedApplicationCleanup

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wobjc-load-method"
#pragma clang diagnostic ignored "-Wcast-function-type-strict"

+ (void)load
{
  Class sessionClass = NSClassFromString(@"XCTRunnerAutomationSession");
  Class processClass = NSClassFromString(@"XCUIApplicationProcess");
  Class monitorClass = NSClassFromString(@"XCUIApplicationMonitor");
  Method connect = FBFindMethod(sessionClass, @"connectToAutomationSessionWithConnection:");
  Method setProcessID = FBFindMethod(processClass, @"setProcessID:");
  Method retainProcess = FBFindMethod(monitorClass, @"retainApplicationProcessUntilCrashHandlingWithPID:");
  if (nil == connect
      || nil == setProcessID
      || nil == retainProcess
      || nil == FBFindMethod(sessionClass, @"connectionPid")
      || nil == FBFindMethod(sessionClass, @"connection")
      || nil == FBFindMethod(processClass, @"processID")
      || nil == FBFindMethod(processClass, @"applicationState")
      || nil == FBFindMethod(processClass, @"device")
      || nil == FBFindMethod(NSClassFromString(@"XCUIDevice"), @"applicationMonitor")
      || nil == FBFindMethod(monitorClass, @"terminationTrackedForApplicationProcess:")) {
    return;
  }

  automationSessions = [NSHashTable weakObjectsHashTable];
  original_connectToAutomationSession = (void (*)(id, SEL, NSXPCConnection *))method_setImplementation(connect, (IMP)FBConnectToAutomationSession);
  original_setProcessID = (void (*)(id, SEL, int))method_setImplementation(setProcessID, (IMP)FBSetProcessID);
  method_setImplementation(retainProcess, (IMP)FBRetainApplicationProcessUntilCrashHandling);
}

#pragma clang diagnostic pop

@end

/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#import <errno.h>
#import <signal.h>

#import "FBLogger.h"

/**
 XCTest leaves three things behind for applications that terminate. They add up in WDA, which is a single
 test that never ends.

 1. The XCUIApplicationProcess. -[XCUIApplicationMonitor retainApplicationProcessUntilCrashHandlingWithPID:] stores it to
    match a crash report that may follow, and the list is only emptied when the next test starts. Without the entry
    -crashedProcessInfo: may ignore the report, and the runner log does not show the method the application crashed in.
    The report can arrive more than a minute after the crash. So the most recent processes are kept, and only older ones
    are removed.

 2. The XCTRunnerAutomationSession and its NSXPCConnection. They retain each other (connection.exportedObject is the
    session), and XCTest never invalidates the connection. Releasing the process object does not help, so the connection
    is invalidated here.

 3. The XCUIApplicationProcess again, if the application was not terminated through XCTest (it crashed or was killed).
    -launchRequestedForApplicationProcess: puts it into launchedApplications. Until the test ends only
    -[XCUIApplication terminate] takes it out, with -terminationTrackedForApplicationProcess:, so the latter is called
    here. The set is only read when a test ends.

 XCTest resets the pid to 0 on exit and also after a termination timeout. In the latter case the app may still be
 running and its session usable. Check the state before -setProcessID: changes it to "not running".
 */

@interface NSObject (FBRunnerAutomationSession)
- (int)connectionPid;
- (NSXPCConnection *)connection;
@end

@interface NSObject (FBApplicationMonitor)
- (dispatch_queue_t)queue;
- (NSMutableDictionary<NSNumber *, id> *)applicationProcessesForCrashDetection; // only used on the queue
- (void)terminationTrackedForApplicationProcess:(id)process;
@end

@interface NSObject (FBApplicationProcess)
- (int)processID;
- (NSUInteger)applicationState;
- (id)device;
- (id)applicationMonitor;
@end

static const NSUInteger FBApplicationStateNotRunning = 1; // XCUIApplicationStateNotRunning

// Number of terminated processes XCTest can still match with a crash report. A kept process
// still holds its invalidated session, and with Xcode 26 its last snapshot. 20 launches usually take longer than a crash
// report (up to 97 s were seen).
static const NSUInteger FBMaxProcessesForCrashDetection = 20;

static NSHashTable *automationSessions; // weak, guarded by @synchronized

static void (*original_connectToAutomationSession)(id, SEL, NSXPCConnection *);
static void (*original_setProcessID)(id, SEL, int);
static void (*original_retainApplicationProcess)(id, SEL, int);

// A launch crash can reset the pid before the session registers. After a termination
// timeout XCTest can also lose the pid while the app is still running. In either case
// we may never see another reset. Share one delayed check across outstanding sessions.
static BOOL checkScheduled = NO; // guarded by @synchronized (automationSessions)

// Signal 0 sends nothing. A sandboxed runner can get EPERM for a live app.
// Only ESRCH confirms absence. If the pid was reused, defer cleanup until it is gone.
static BOOL FBProcessHasExited(int pid)
{
  return pid > 0 && -1 == kill(pid, 0) && ESRCH == errno;
}

// A positive pid is a confirmed XCTest termination. Zero means check for missed exits.
static void FBInvalidateAutomationSessions(int terminatedPid)
{
  NSArray *sessions;
  @synchronized (automationSessions) {
    sessions = automationSessions.allObjects;
  }
  for (id session in sessions) {
    int pid = [session connectionPid];
    if (terminatedPid > 0 && pid != terminatedPid) {
      continue;
    }
    NSXPCConnection *connection = [session connection];
    BOOL disconnected = nil == connection.exportedObject;
    if (0 == terminatedPid && !disconnected && !FBProcessHasExited(pid)) {
      continue;
    }
    // A normal termination and the delayed check can see the same session.
    // Claim only this session, never a replacement found by pid after the check.
    @synchronized (automationSessions) {
      if (![automationSessions containsObject:session]) {
        continue;
      }
      [automationSessions removeObject:session];
    }
    if (!disconnected) {
      [connection invalidate];
    }
  }
}

// Called with automationSessions locked.
static void FBScheduleSessionCheck(void)
{
  if (checkScheduled || nil == automationSessions.anyObject) {
    return;
  }
  checkScheduled = YES;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 5 * NSEC_PER_SEC),
                 dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
    @autoreleasepool {
      FBInvalidateAutomationSessions(0);
    }
    @synchronized (automationSessions) {
      checkScheduled = NO;
      FBScheduleSessionCheck();
    }
  });
}

static void FBConnectToAutomationSession(id self, SEL _cmd, NSXPCConnection *connection)
{
  original_connectToAutomationSession(self, _cmd, connection);
  @synchronized (automationSessions) {
    [automationSessions addObject:self];
    FBScheduleSessionCheck();
  }
}

static void FBRetainApplicationProcessUntilCrashHandling(id self, SEL _cmd, int pid)
{
  original_retainApplicationProcess(self, _cmd, pid);
  // The original adds the process on the same serial queue
  dispatch_async([self queue], ^{
    NSMutableDictionary<NSNumber *, id> *processes = [self applicationProcessesForCrashDetection];
    if (nil == processes[@(pid)]) {
      return; // XCTest does not know the pid and stored nothing
    }
    NSMutableOrderedSet<NSNumber *> *pids = objc_getAssociatedObject(self, _cmd);
    if (nil == pids) {
      pids = [NSMutableOrderedSet orderedSet];
      objc_setAssociatedObject(self, _cmd, pids, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
    }
    [pids removeObject:@(pid)]; // the pid may have been used before
    [pids addObject:@(pid)];
    while (pids.count > FBMaxProcessesForCrashDetection) {
      [processes removeObjectForKey:(NSNumber *)pids.firstObject];
      [pids removeObjectAtIndex:0];
    }
  });
}

static void FBSetProcessID(id self, SEL _cmd, int pid)
{
  int previousPid = [self processID];
  BOOL isGone = 0 == pid && previousPid > 0 && FBApplicationStateNotRunning == [self applicationState];
  original_setProcessID(self, _cmd, pid);
  if (isGone) {
    @autoreleasepool {
      FBInvalidateAutomationSessions(previousPid);
    }
    [[[self device] applicationMonitor] terminationTrackedForApplicationProcess:self];
  }
}

static Method FBFindMethod(Class cls, NSString *name)
{
  Method method = class_getInstanceMethod(cls, NSSelectorFromString(name));
  if (nil == method) {
    [FBLogger logFmt:@"Terminated applications are not cleaned up: could not find method -[%@ %@]", cls, name];
  }
  return method;
}

// The replacements only fit methods that return nothing and take one argument of the given type
static Method FBFindMethodToReplace(Class cls, NSString *name, const char *argumentType)
{
  Method method = FBFindMethod(cls, name);
  if (nil == method) {
    return nil;
  }
  NSMethodSignature *signature = [NSMethodSignature signatureWithObjCTypes:(const char *)method_getTypeEncoding(method)];
  if (3 != signature.numberOfArguments
      || 0 != strcmp(signature.methodReturnType, @encode(void))
      || 0 != strcmp([signature getArgumentTypeAtIndex:2], argumentType)) {
    [FBLogger logFmt:@"Terminated applications are not cleaned up: -[%@ %@] has an unexpected signature", cls, name];
    return nil;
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
  Method connect = FBFindMethodToReplace(sessionClass, @"connectToAutomationSessionWithConnection:", @encode(id));
  Method setProcessID = FBFindMethodToReplace(processClass, @"setProcessID:", @encode(int));
  Method retainProcess = FBFindMethodToReplace(monitorClass, @"retainApplicationProcessUntilCrashHandlingWithPID:", @encode(int));
  if (nil == connect
      || nil == setProcessID
      || nil == retainProcess
      || nil == FBFindMethod(sessionClass, @"connectionPid")
      || nil == FBFindMethod(sessionClass, @"connection")
      || nil == FBFindMethod(processClass, @"processID")
      || nil == FBFindMethod(processClass, @"applicationState")
      || nil == FBFindMethod(processClass, @"device")
      || nil == FBFindMethod(NSClassFromString(@"XCUIDevice"), @"applicationMonitor")
      || nil == FBFindMethod(monitorClass, @"queue")
      || nil == FBFindMethod(monitorClass, @"applicationProcessesForCrashDetection")
      || nil == FBFindMethod(monitorClass, @"terminationTrackedForApplicationProcess:")) {
    return;
  }

  automationSessions = [NSHashTable weakObjectsHashTable];
  original_connectToAutomationSession = (void (*)(id, SEL, NSXPCConnection *))method_setImplementation(connect, (IMP)FBConnectToAutomationSession);
  original_setProcessID = (void (*)(id, SEL, int))method_setImplementation(setProcessID, (IMP)FBSetProcessID);
  original_retainApplicationProcess = (void (*)(id, SEL, int))method_setImplementation(retainProcess, (IMP)FBRetainApplicationProcessUntilCrashHandling);
}

#pragma clang diagnostic pop

@end

/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBGestureQueue.h"

#import <stdatomic.h>

#import "FBErrorBuilder.h"
#import "FBLogger.h"
#import "FBXCTestDaemonsProxy.h"
#import "XCSynthesizedEventRecord.h"

static atomic_int fbGesturesPending;
static atomic_int fbGesturesEnqueued;
static atomic_int fbGesturesFailed;
static atomic_int fbGesturesRejected;

static NSMutableDictionary<NSString *, NSMutableDictionary *> *fbGestureResults;
static NSMutableArray<NSString *> *fbGestureResultOrder;

static const int32_t FBMaxPendingGestures = 16;
static const NSUInteger FBMaxGestureResults = 32;
static NSTimeInterval fbGestureResultLifetime = 60.0;

static dispatch_queue_t fbGestureQueue;
static NSDate *fbGestureActiveStart;
static NSString *fbGestureActiveId;
static NSString *fbGestureActiveName;
static NSUInteger fbGestureGeneration;
static const NSTimeInterval FBDefaultMaxGestureSynthesisAge = 30.0;
static NSTimeInterval fbMaxGestureSynthesisAge = FBDefaultMaxGestureSynthesisAge;
static NSTimeInterval fbGestureActiveTimeout = FBDefaultMaxGestureSynthesisAge;
static BOOL fbGestureStranded = NO;

@interface FBGestureQueue ()
+ (dispatch_queue_t)makeQueue;
+ (dispatch_queue_t)getQueue;
+ (NSUInteger)getGeneration;
+ (BOOL)recoverIfStuck;
+ (void)recordGesture:(NSString *)gestureId
                 name:(NSString *)name
                state:(NSString *)state
                error:(NSError *)error
           generation:(NSUInteger)generation;
+ (void)setMaxSynthesisAgeForTesting:(NSTimeInterval)age;
+ (void)setResultLifetimeForTesting:(NSTimeInterval)lifetime;
@end

@implementation FBGestureQueue

+ (NSTimeInterval)defaultWaitTimeout
{
  return 5.0;
}

+ (FBGestureEnqueueResult)enqueueEvent:(XCSynthesizedEventRecord *)event
                                  name:(NSString *)name
                             gestureId:(NSString *)gestureId
{
  [self recoverIfStuck];
  @synchronized([FBGestureQueue class]) {
    if (fbGestureStranded) {
      atomic_fetch_add_explicit(&fbGesturesRejected, 1, memory_order_relaxed);
      return FBGestureEnqueueResultUnavailable;
    }
  }
  if (gestureId.length > 0) {
    @synchronized([FBGestureQueue class]) {
      NSDictionary *existing = fbGestureResults[gestureId];
      if (nil != existing) {
        BOOL pending = [existing[@"state"] isEqualToString:@"pending"];
        BOOL completed = [existing[@"state"] isEqualToString:@"completed"];
        NSTimeInterval age = [[NSDate date] timeIntervalSince1970] - [existing[@"updatedAt"] doubleValue];
        // A failed id may be retried immediately; only a live or recently completed id is reserved.
        if (pending || (completed && age <= fbGestureResultLifetime)) {
          atomic_fetch_add_explicit(&fbGesturesRejected, 1, memory_order_relaxed);
          return FBGestureEnqueueResultDuplicateGestureId;
        }
        [fbGestureResultOrder removeObject:gestureId];
        [fbGestureResults removeObjectForKey:gestureId];
      }
    }
  }
  if (atomic_fetch_add_explicit(&fbGesturesPending, 1, memory_order_relaxed) >= FBMaxPendingGestures) {
    atomic_fetch_sub_explicit(&fbGesturesPending, 1, memory_order_relaxed);
    atomic_fetch_add_explicit(&fbGesturesRejected, 1, memory_order_relaxed);
    return FBGestureEnqueueResultQueueFull;
  }
  atomic_fetch_add_explicit(&fbGesturesEnqueued, 1, memory_order_relaxed);
  NSUInteger eventGeneration = [self getGeneration];
  [self recordGesture:gestureId name:name state:@"pending" error:nil generation:eventGeneration];
  dispatch_async([self getQueue], ^{
    @synchronized([FBGestureQueue class]) {
      if (eventGeneration != fbGestureGeneration) {
        return;
      }
      fbGestureActiveStart = [NSDate date];
      fbGestureActiveTimeout = event.maximumOffset > 0
        ? MAX(fbMaxGestureSynthesisAge, event.maximumOffset + MIN(5.0, fbMaxGestureSynthesisAge))
        : fbMaxGestureSynthesisAge;
      fbGestureActiveId = gestureId;
      fbGestureActiveName = name;
    }
    NSPort *keepAlive = [NSPort port];
    [[NSRunLoop currentRunLoop] addPort:keepAlive forMode:NSDefaultRunLoopMode];
    NSError *error = nil;
    BOOL succeeded = [FBXCTestDaemonsProxy synthesizeEventWithRecord:event error:&error];
    [[NSRunLoop currentRunLoop] removePort:keepAlive forMode:NSDefaultRunLoopMode];
    @synchronized([FBGestureQueue class]) {
      if (eventGeneration != fbGestureGeneration) {
        // The old worker finally returned. Its gesture already failed and the queue
        // was replaced, so clear the stranded flag before dropping the result.
        fbGestureStranded = NO;
        return;
      }
      fbGestureActiveStart = nil;
      fbGestureActiveId = nil;
      fbGestureActiveName = nil;
      if (!succeeded) {
        atomic_fetch_add_explicit(&fbGesturesFailed, 1, memory_order_relaxed);
      }
      [self recordGesture:gestureId
                     name:name
                    state:succeeded ? @"completed" : @"failed"
                    error:error
               generation:eventGeneration];
      atomic_fetch_sub_explicit(&fbGesturesPending, 1, memory_order_relaxed);
    }
    if (!succeeded) {
      [FBLogger logFmt:@"Failed to synthesize the %@ event without waiting for confirmation: %@",
       name, error.localizedDescription ?: @"unknown error"];
    }
  });
  return FBGestureEnqueueResultQueued;
}

+ (BOOL)waitUntilIdleWithTimeout:(NSTimeInterval)timeout
{
  [self recoverIfStuck];
  @synchronized([FBGestureQueue class]) {
    if (fbGestureStranded) {
      return NO;
    }
    if (atomic_load(&fbGesturesPending) == 0 && nil == fbGestureActiveStart) {
      return YES;
    }
  }
  dispatch_semaphore_t drained = dispatch_semaphore_create(0);
  dispatch_async([self getQueue], ^{
    dispatch_semaphore_signal(drained);
  });
  return dispatch_semaphore_wait(drained,
                                 dispatch_time(DISPATCH_TIME_NOW, (int64_t)(timeout * NSEC_PER_SEC))) == 0;
}

+ (void)drainWithTimeout
{
  if (![self waitUntilIdleWithTimeout:[self defaultWaitTimeout]]) {
    [FBLogger logFmt:@"Timed out waiting for the fast gesture queue to drain"];
  }
}

+ (void)resetSessionState
{
  @synchronized([FBGestureQueue class]) {
    BOOL inFlight = nil != fbGestureActiveStart;
    fbGestureGeneration += 1;
    fbGestureStranded = fbGestureStranded || inFlight;
    fbGestureActiveStart = nil;
    fbGestureActiveId = nil;
    fbGestureActiveName = nil;
    atomic_store(&fbGesturesPending, 0);
    [fbGestureResults removeAllObjects];
    [fbGestureResultOrder removeAllObjects];
    // Drop the old queue even if its in-flight synthesis is stuck; the generation
    // check makes its late callback harmless.
    fbGestureQueue = [self makeQueue];
  }
}

+ (NSDictionary *)stats
{
  NSDictionary *counters = @{
    @"pending": @(atomic_load(&fbGesturesPending)),
    @"enqueued": @(atomic_load(&fbGesturesEnqueued)),
    @"failed": @(atomic_load(&fbGesturesFailed)),
    @"rejected": @(atomic_load(&fbGesturesRejected)),
  };
  @synchronized([FBGestureQueue class]) {
    NSTimeInterval now = [[NSDate date] timeIntervalSince1970];
    for (NSString *gestureId in [fbGestureResultOrder copy]) {
      NSDictionary *result = fbGestureResults[gestureId];
      BOOL pending = [result[@"state"] isEqualToString:@"pending"];
      if (!pending && now - [result[@"updatedAt"] doubleValue] > fbGestureResultLifetime) {
        [fbGestureResultOrder removeObject:gestureId];
        [fbGestureResults removeObjectForKey:gestureId];
      }
    }
    NSMutableDictionary *stats = [counters mutableCopy];
    stats[@"recent"] = fbGestureResults.count > 0 ? [fbGestureResults copy] : @{};
    stats[@"inFlightSeconds"] = nil != fbGestureActiveStart
      ? @([[NSDate date] timeIntervalSinceDate:fbGestureActiveStart])
      : @0;
    stats[@"stranded"] = @(fbGestureStranded);
    return [stats copy];
  }
}

+ (dispatch_queue_t)makeQueue
{
  dispatch_queue_t queue = dispatch_queue_create("com.facebook.WebDriverAgent.fast-gesture",
                                                DISPATCH_QUEUE_SERIAL);
  dispatch_set_target_queue(queue,
                            dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0));
  return queue;
}

+ (dispatch_queue_t)getQueue
{
  @synchronized([FBGestureQueue class]) {
    if (nil == fbGestureQueue) {
      fbGestureQueue = [self makeQueue];
    }
    return fbGestureQueue;
  }
}

+ (NSUInteger)getGeneration
{
  @synchronized([FBGestureQueue class]) {
    return fbGestureGeneration;
  }
}

+ (BOOL)recoverIfStuck
{
  @synchronized([FBGestureQueue class]) {
    if (nil == fbGestureActiveStart
        || [[NSDate date] timeIntervalSinceDate:fbGestureActiveStart] < fbGestureActiveTimeout) {
      return NO;
    }
    [FBLogger logFmt:@"Fast gesture has been in flight for more than %.2f seconds; measuring it as stuck",
     fbGestureActiveTimeout];
    NSError *stuckError = [[[FBErrorBuilder builder]
      withDescriptionFormat:@"Fast gesture synthesis timed out after %.2f seconds", fbGestureActiveTimeout]
      build];
    NSInteger dropped = atomic_exchange(&fbGesturesPending, 0);
    for (NSString *gestureId in [fbGestureResults copy]) {
      NSMutableDictionary *result = fbGestureResults[gestureId];
      if ([result[@"state"] isEqualToString:@"pending"]) {
        [self recordGesture:gestureId
                       name:result[@"name"]
                      state:@"failed"
                      error:stuckError
                 generation:fbGestureGeneration];
      }
    }
    fbGestureGeneration += 1;
    fbGestureStranded = YES;
    fbGestureActiveStart = nil;
    fbGestureActiveId = nil;
    fbGestureActiveName = nil;
    atomic_fetch_add_explicit(&fbGesturesFailed, (int32_t)dropped, memory_order_relaxed);
    fbGestureQueue = [self makeQueue];
    return YES;
  }
}

+ (void)recordGesture:(NSString *)gestureId
                 name:(NSString *)name
                state:(NSString *)state
                error:(NSError *)error
           generation:(NSUInteger)generation
{
  if (gestureId.length == 0) {
    return;
  }
  @synchronized([FBGestureQueue class]) {
    if (generation != fbGestureGeneration) {
      return;
    }
    if (nil == fbGestureResults) {
      fbGestureResults = [NSMutableDictionary dictionary];
      fbGestureResultOrder = [NSMutableArray array];
    }
    NSMutableDictionary *result = [NSMutableDictionary dictionaryWithDictionary:@{
      @"name": name,
      @"state": state,
      @"updatedAt": @([[NSDate date] timeIntervalSince1970]),
    }];
    if (nil != error) {
      result[@"error"] = error.localizedDescription ?: @"unknown error";
    }
    if (![fbGestureResultOrder containsObject:gestureId]) {
      [fbGestureResultOrder addObject:gestureId];
    }
    fbGestureResults[gestureId] = result;
    while (fbGestureResultOrder.count > FBMaxGestureResults) {
      NSString *oldest = fbGestureResultOrder.firstObject;
      [fbGestureResultOrder removeObjectAtIndex:0];
      [fbGestureResults removeObjectForKey:oldest];
    }
  }
}

+ (void)setMaxSynthesisAgeForTesting:(NSTimeInterval)age
{
  @synchronized([FBGestureQueue class]) {
    fbMaxGestureSynthesisAge = age;
  }
}

+ (void)setResultLifetimeForTesting:(NSTimeInterval)lifetime
{
  @synchronized([FBGestureQueue class]) {
    fbGestureResultLifetime = lifetime;
  }
}

@end

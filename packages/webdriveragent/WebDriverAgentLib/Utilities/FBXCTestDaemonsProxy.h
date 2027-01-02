/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#if !TARGET_OS_TV
#import <CoreLocation/CoreLocation.h>
#endif

#import "XCSynthesizedEventRecord.h"

NS_ASSUME_NONNULL_BEGIN

@protocol XCTMessagingChannel_RunnerToDaemon;
@class FBScreenRecordingRequest, FBScreenRecordingPromise;

@interface FBXCTestDaemonsProxy : NSObject

/** Return the current runner connection to the XCTest daemon. */
+ (id<XCTMessagingChannel_RunnerToDaemon>)testRunnerProxy;

#if !TARGET_OS_TV && !TARGET_OS_WATCH
/** Return a runner proxy that supports direct playback with a configurable confirmation interval, or nil. */
+ (nullable id)eventSynthesisProxy;

/**
 Send a record through a previously checked eventSynthesisProxy. The interval
 limits the wait for implicit confirmation after playback, in seconds.
 Return NO and set error on failure. The record may already have been delivered.
 */
+ (BOOL)synthesizeEventWithRecord:(XCSynthesizedEventRecord *)record
                            proxy:(id)proxy
             confirmationInterval:(NSTimeInterval)interval
                            error:(NSError **)error;
#endif

/** Send a record and wait for XCTest. Return NO and set `error` if synthesis fails. */
+ (BOOL)synthesizeEventWithRecord:(XCSynthesizedEventRecord *)record
                            error:(NSError *__autoreleasing*)error;

/**
 Send a record and wait for completion. Set `wakeOnCompletion` to YES to
 wake the run loop directly for time-sensitive actions. Return NO and set
 `error` if XCTest reports a synthesis failure.
 */
+ (BOOL)synthesizeEventWithRecord:(XCSynthesizedEventRecord *)record
                 wakeOnCompletion:(BOOL)wakeOnCompletion
                            error:(NSError *__autoreleasing*)error;

/** Ask the specified application to open the URL. Return NO on failure. */
+ (BOOL)openURL:(NSURL *)url usingApplication:(NSString *)bundleId error:(NSError **)error;

/** Ask the system to open the URL in its default application. Return NO on failure. */
+ (BOOL)openDefaultApplicationForURL:(NSURL *)url error:(NSError **)error;

/** Start recording and return a promise for its metadata, or nil on failure. */
+ (nullable FBScreenRecordingPromise *)startScreenRecordingWithRequest:(FBScreenRecordingRequest *)request
                                                                 error:(NSError **)error;

/** Stop the recording identified by the UUID. Return NO on failure. */
+ (BOOL)stopScreenRecordingWithUUID:(NSUUID *)uuid
                              error:(NSError **)error;

#if !TARGET_OS_TV
/** Set the simulated device location. Return NO if unsupported or unsuccessful. */
+ (BOOL)setSimulatedLocation:(CLLocation *)location error:(NSError **)error;

/** Return the simulated location, or nil if unavailable. Check `error` for a query failure. */
+ (nullable CLLocation *)getSimulatedLocation:(NSError **)error;
/** Clear the simulated location. Return NO if unsupported or unsuccessful. */
+ (BOOL)clearSimulatedLocation:(NSError **)error;
#endif

@end

NS_ASSUME_NONNULL_END

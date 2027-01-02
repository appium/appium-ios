/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBElementCommands.h"

#import "FBConfiguration.h"
#import "FBGestureQueue.h"
#import "FBLogger.h"
#import "FBScreen.h"
#import "FBDuoElementTap.h"
#import "FBGestureCoordinateContext.h"
#import "FBRoute.h"
#import "FBRouteRequest.h"
#import "FBRunLoopSpinner.h"
#import "FBElementCache.h"
#import "FBErrorBuilder.h"
#import "FBSession.h"
#import "FBElementUtils.h"
#import "FBMacros.h"
#import "FBMathUtils.h"
#import "FBRuntimeUtils.h"
#import "NSPredicate+FBFormat.h"
#import "XCTestPrivateSymbols.h"
#import "XCUIApplication+FBTouchAction.h"
#import "XCUICoordinate.h"
#import "XCUIScreen.h"
#import "XCUIDevice.h"
#import "XCUIElement+FBIsVisible.h"
#import "XCUIElement+FBPickerWheel.h"
#import "XCUIElement+FBScrolling.h"
#import "XCUIElement+FBForceTouch.h"
#import "XCUIElement+FBSwiping.h"
#import "XCUIElement+FBTyping.h"
#import "XCUIElement+FBUtilities.h"
#import "XCUIElement+FBWebDriverAttributes.h"
#import "XCUIElement+FBTVFocuse.h"
#import "XCUIElement+FBResolve.h"
#import "XCUIElement+FBUID.h"
#import "FBElementTypeTransformer.h"
#import "XCUIElement.h"
#import "XCUIElementQuery.h"
#import "FBXCodeCompatibility.h"

#if !TARGET_OS_TV
typedef XCUICoordinate * _Nullable (^FBGestureCoordinateResolver)(CGVector offset, NSError **error);
#endif

@interface FBElementCommands ()
@end

static XCUIApplication *FBApplicationForElement(XCUIElement *element)
{
  return [element isKindOfClass:XCUIApplication.class]
    ? (XCUIApplication *)element
    : element.application;
}

@implementation FBElementCommands

#pragma mark - <FBCommandHandler>

+ (NSArray *)routes
{
  return
  @[
    [[FBRoute GET:@"/window/size"] respondWithTarget:self action:@selector(handleGetWindowSize:)],
    [[FBRoute GET:@"/window/rect"] respondWithTarget:self action:@selector(handleGetWindowRect:)],
    [[FBRoute GET:@"/window/size"].withoutSession respondWithTarget:self action:@selector(handleGetWindowSize:)],
    [[FBRoute GET:@"/element/:uuid/enabled"] respondWithTarget:self action:@selector(handleGetEnabled:)],
    [[FBRoute GET:@"/element/:uuid/rect"] respondWithTarget:self action:@selector(handleGetRect:)],
    [[FBRoute GET:@"/element/:uuid/attribute/:name"] respondWithTarget:self action:@selector(handleGetAttribute:)],
    [[FBRoute GET:@"/element/:uuid/text"] respondWithTarget:self action:@selector(handleGetText:)],
    [[FBRoute GET:@"/element/:uuid/displayed"] respondWithTarget:self action:@selector(handleGetDisplayed:)],
    [[FBRoute GET:@"/element/:uuid/selected"] respondWithTarget:self action:@selector(handleGetSelected:)],
    [[FBRoute GET:@"/element/:uuid/name"] respondWithTarget:self action:@selector(handleGetName:)],
    [[FBRoute POST:@"/element/:uuid/value"] respondWithTarget:self action:@selector(handleSetValue:)],
    [[FBRoute POST:@"/element/:uuid/click"] respondWithTarget:self action:@selector(handleClick:)],
    [[FBRoute POST:@"/element/:uuid/clear"] respondWithTarget:self action:@selector(handleClear:)],
    // W3C element screenshot
    [[FBRoute GET:@"/element/:uuid/screenshot"] respondWithTarget:self action:@selector(handleElementScreenshot:)],
    // JSONWP element screenshot
    [[FBRoute GET:@"/screenshot/:uuid"] respondWithTarget:self action:@selector(handleElementScreenshot:)],
    [[FBRoute GET:@"/wda/element/:uuid/accessible"] respondWithTarget:self action:@selector(handleGetAccessible:)],
    [[FBRoute GET:@"/wda/element/:uuid/accessibilityContainer"] respondWithTarget:self action:@selector(handleGetIsAccessibilityContainer:)],
#if TARGET_OS_TV
    [[FBRoute GET:@"/element/:uuid/attribute/focused"] respondWithTarget:self action:@selector(handleGetFocused:)],
    [[FBRoute POST:@"/wda/element/:uuid/focuse"] respondWithTarget:self action:@selector(handleFocuse:)],
#elif !TARGET_OS_WATCH
    // Gesture synthesis isn't supported on watchOS - only /element/:uuid/click is available.
    [[FBRoute POST:@"/wda/element/:uuid/swipe"] respondWithTarget:self action:@selector(handleSwipe:)],
    [[FBRoute POST:@"/wda/swipe"] respondWithTarget:self action:@selector(handleSwipe:)],

    [[FBRoute POST:@"/wda/element/:uuid/pinch"] respondWithTarget:self action:@selector(handlePinch:)],
    [[FBRoute POST:@"/wda/pinch"] respondWithTarget:self action:@selector(handlePinch:)],

    [[FBRoute POST:@"/wda/element/:uuid/rotate"] respondWithTarget:self action:@selector(handleRotate:)],
    [[FBRoute POST:@"/wda/rotate"] respondWithTarget:self action:@selector(handleRotate:)],

    [[FBRoute POST:@"/wda/element/:uuid/doubleTap"] respondWithTarget:self action:@selector(handleDoubleTap:)],
    [[FBRoute POST:@"/wda/doubleTap"] respondWithTarget:self action:@selector(handleDoubleTap:)],

    [[FBRoute POST:@"/wda/element/:uuid/twoFingerTap"] respondWithTarget:self action:@selector(handleTwoFingerTap:)],
    [[FBRoute POST:@"/wda/twoFingerTap"] respondWithTarget:self action:@selector(handleTwoFingerTap:)],

    [[FBRoute POST:@"/wda/element/:uuid/tapWithNumberOfTaps"] respondWithTarget:self
                                                                         action:@selector(handleTapWithNumberOfTaps:)],
    [[FBRoute POST:@"/wda/tapWithNumberOfTaps"] respondWithTarget:self
                                                           action:@selector(handleTapWithNumberOfTaps:)],

    [[FBRoute POST:@"/wda/element/:uuid/touchAndHold"] respondWithTarget:self action:@selector(handleTouchAndHold:)],
    [[FBRoute POST:@"/wda/touchAndHold"] respondWithTarget:self action:@selector(handleTouchAndHold:)],

    [[FBRoute POST:@"/wda/element/:uuid/scroll"] respondWithTarget:self action:@selector(handleScroll:)],
    [[FBRoute POST:@"/wda/scroll"] respondWithTarget:self action:@selector(handleScroll:)],

    [[FBRoute POST:@"/wda/element/:uuid/scrollTo"] respondWithTarget:self action:@selector(handleScrollTo:)],

    [[FBRoute POST:@"/wda/element/:uuid/dragfromtoforduration"] respondWithTarget:self action:@selector(handleDrag:)],
    [[FBRoute POST:@"/wda/dragfromtoforduration"] respondWithTarget:self action:@selector(handleDrag:)],

    [[FBRoute POST:@"/wda/element/:uuid/pressAndDragWithVelocity"] respondWithTarget:self action:@selector(handlePressAndDragWithVelocity:)],
    [[FBRoute POST:@"/wda/pressAndDragWithVelocity"] respondWithTarget:self action:@selector(handlePressAndDragCoordinateWithVelocity:)],

    [[FBRoute POST:@"/wda/element/:uuid/forceTouch"] respondWithTarget:self action:@selector(handleForceTouch:)],
    [[FBRoute POST:@"/wda/forceTouch"] respondWithTarget:self action:@selector(handleForceTouch:)],

    [[FBRoute POST:@"/wda/element/:uuid/tap"] respondWithTarget:self action:@selector(handleTap:)],
    [[FBRoute POST:@"/wda/tap"] respondWithTarget:self action:@selector(handleTap:)],

    [[FBRoute POST:@"/wda/pickerwheel/:uuid/select"] respondWithTarget:self action:@selector(handleWheelSelect:)],
#endif
    [[FBRoute POST:@"/wda/keys"] respondWithTarget:self action:@selector(handleKeys:)],
  ];
}


#pragma mark - Commands

+ (id<FBResponsePayload>)handleGetEnabled:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  return FBResponseWithObject(@(element.isWDEnabled));
}

+ (id<FBResponsePayload>)handleGetRect:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  return FBResponseWithObject(element.wdRect);
}

+ (id<FBResponsePayload>)handleGetAttribute:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  NSString *attributeName = request.parameters[@"name"];
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  id attributeValue = [element fb_valueForWDAttributeName:attributeName];
  return FBResponseWithObject(attributeValue ?: [NSNull null]);
}

+ (id<FBResponsePayload>)handleGetText:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  // https://github.com/appium/appium-xcuitest-driver/issues/2552
  id<FBXCElementSnapshot> snapshot = [element fb_customSnapshot];
  FBXCElementSnapshotWrapper *wrappedSnapshot = [FBXCElementSnapshotWrapper ensureWrapped:snapshot];
  id text = FBFirstNonEmptyValue(wrappedSnapshot.wdValue, wrappedSnapshot.wdLabel);
  return FBResponseWithObject(text ?: @"");
}

+ (id<FBResponsePayload>)handleGetDisplayed:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  return FBResponseWithObject(@(element.isWDVisible));
}

+ (id<FBResponsePayload>)handleGetAccessible:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  return FBResponseWithObject(@(element.isWDAccessible));
}

+ (id<FBResponsePayload>)handleGetIsAccessibilityContainer:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  return FBResponseWithObject(@(element.isWDAccessibilityContainer));
}

+ (id<FBResponsePayload>)handleGetName:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  return FBResponseWithObject(element.wdType);
}

+ (id<FBResponsePayload>)handleGetSelected:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  return FBResponseWithObject(@(element.wdSelected));
}

+ (id<FBResponsePayload>)handleSetValue:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]
                                       checkStaleness:YES];
  id value = request.arguments[@"value"] ?: request.arguments[@"text"];
  if (!value) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:@"Neither 'value' nor 'text' parameter is provided" traceback:nil]);
  }
  NSString *textToType = [value isKindOfClass:NSArray.class]
    ? [value componentsJoinedByString:@""]
    : value;
  XCUIElementType elementType = [element elementType];
#if !TARGET_OS_TV && !TARGET_OS_WATCH
  if (elementType == XCUIElementTypePickerWheel) {
    [element adjustToPickerWheelValue:textToType];
    return FBResponseWithOK();
  }
#endif
  if (elementType == XCUIElementTypeSlider) {
    CGFloat sliderValue = textToType.floatValue;
    if (sliderValue < 0.0 || sliderValue > 1.0 ) {
      return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:@"Value of slider should be in 0..1 range" traceback:nil]);
    }
    [element adjustToNormalizedSliderPosition:sliderValue];
    return FBResponseWithOK();
  }
  NSUInteger frequency = (NSUInteger)[request.arguments[@"frequency"] longLongValue] ?: FBConfiguration.sharedInstance.maxTypingFrequency;
  NSError *error = nil;
  // checkStaleness:YES above already took a fresh, verified-live snapshot of
  // `element` and cached it as `lastSnapshot` - reuse it instead of paying
  // for another round trip.
  id<FBXCElementSnapshot> snapshot = element.lastSnapshot ?: element.fb_cachedSnapshot ?: [element fb_standardSnapshot];
  if (![element fb_typeText:textToType
                shouldClear:NO
                  frequency:frequency
                   snapshot:snapshot
                      error:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
  }
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleClick:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"] checkStaleness:YES];
#if !TARGET_OS_TV
  return [self tapElement:element offset:nil request:nil];
#else
  NSError *error = nil;
  if (![element fb_selectWithError:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
  }
  return FBResponseWithOK();
#endif
}

+ (id<FBResponsePayload>)handleClear:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  NSError *error;
  if (![element fb_clearTextWithError:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
  }
  return FBResponseWithOK();
}

#if TARGET_OS_TV
+ (id<FBResponsePayload>)handleGetFocused:(FBRouteRequest *)request
{
  // `BOOL isFocused = [elementCache elementForUUID:request.parameters[@"uuid"]];`
  // returns wrong true/false after moving focus by key up/down, for example.
  // Thus, ensure the focus compares the status with `fb_focusedElement`.
  BOOL isFocused = NO;
  XCUIElement *focusedElement = request.session.activeApplication.fb_focusedElement;
  if (focusedElement != nil) {
    FBElementCache *elementCache = request.session.elementCache;
    BOOL useNativeCachingStrategy = request.session.useNativeCachingStrategy;
    NSString *focusedUUID = [elementCache storeElement:(useNativeCachingStrategy
                                                        ? focusedElement
                                                        : [focusedElement fb_stableInstanceWithUid:focusedElement.fb_uid])];
    focusedElement.lastSnapshot = nil;
    if (focusedUUID && [focusedUUID isEqualToString:(id)request.parameters[@"uuid"]]) {
      isFocused = YES;
    }
  }

  return FBResponseWithObject(@(isFocused));
}

+ (id<FBResponsePayload>)handleFocuse:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  NSError *error;
  if (![element fb_setFocusWithError:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
  }
  return FBResponseWithStatus([FBCommandStatus okWithValue: FBDictionaryResponseWithElement(element, FBConfiguration.sharedInstance.shouldUseCompactResponses)]);
}
#else
+ (id<FBResponsePayload>)handleDoubleTap:(FBRouteRequest *)request
{
  NSError *error;
  id target = [self targetWithXyCoordinatesFromRequest:request error:&error];
  if (nil == target) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:error.localizedDescription
                                                                       traceback:nil]);
  }
  [target doubleTap];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleTwoFingerTap:(FBRouteRequest *)request
{
  XCUIElement *element = [self targetFromRequest:request];
  [element twoFingerTap];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleTapWithNumberOfTaps:(FBRouteRequest *)request
{
  if (nil == request.arguments[@"numberOfTaps"] || nil == request.arguments[@"numberOfTouches"]) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:@"Both 'numberOfTaps' and 'numberOfTouches' arguments must be provided"
                                                                       traceback:nil]);
  }
  XCUIElement *element = [self targetFromRequest:request];
  [element tapWithNumberOfTaps:[request.arguments[@"numberOfTaps"] integerValue]
               numberOfTouches:[request.arguments[@"numberOfTouches"] integerValue]];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleTouchAndHold:(FBRouteRequest *)request
{
  NSError *error;
  id target = [self targetWithXyCoordinatesFromRequest:request error:&error];
  if (nil == target) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:error.localizedDescription
                                                                       traceback:nil]);
  }
  [target pressForDuration:[request.arguments[@"duration"] doubleValue]];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handlePressAndDragWithVelocity:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [self targetFromRequest:request];
  [element pressForDuration:[request.arguments[@"pressDuration"] doubleValue]
          thenDragToElement:[elementCache elementForUUID:(NSString *)request.arguments[@"toElement"] checkStaleness:YES]
               withVelocity:[request.arguments[@"velocity"] doubleValue]
        thenHoldForDuration:[request.arguments[@"holdDuration"] doubleValue]];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handlePressAndDragCoordinateWithVelocity:(FBRouteRequest *)request
{
  XCUIApplication *application = request.session.activeApplication;
  NSError *error;
  CGVector startOffset = CGVectorMake((CGFloat)[request.arguments[@"fromX"] doubleValue],
                                     (CGFloat)[request.arguments[@"fromY"] doubleValue]);
  CGVector endOffset = CGVectorMake([request.arguments[@"toX"] doubleValue],
                                    [request.arguments[@"toY"] doubleValue]);
  NSArray<XCUICoordinate *> *coordinates = [self.class gestureCoordinatesWithOffsets:
    @[[NSValue valueWithCGVector:startOffset], [NSValue valueWithCGVector:endOffset]] element:application error:&error];
  if (nil == coordinates) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
  }
  XCUICoordinate *startCoordinate = coordinates[0];
  XCUICoordinate *endCoordinate = coordinates[1];
  if (![application fb_pressAtCoordinate:startCoordinate
                             forDuration:[request.arguments[@"pressDuration"] doubleValue]
                    thenDragToCoordinate:endCoordinate
                            withVelocity:[request.arguments[@"velocity"] doubleValue]
                     thenHoldForDuration:[request.arguments[@"holdDuration"] doubleValue]
                                   error:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
  }
  return FBResponseWithOK();
}

+ (XCUIElement *)scrollSearchScopeFromRequest:(FBRouteRequest *)request
{
  NSString *uuid = request.parameters[@"uuid"];
  return uuid ? [request.session.elementCache searchScopeForUUID:uuid checkStaleness:YES] : request.session.activeApplication;
}

+ (id<FBResponsePayload>)handleScroll:(FBRouteRequest *)request
{
  // Using presence of arguments as a way to convey control flow seems like a pretty bad idea but it's
  // what ios-driver did and sadly, we must copy them.
  NSString *const name = request.arguments[@"name"];
  if (name) {
    XCUIElement *element = [self scrollSearchScopeFromRequest:request];
    XCUIElement *childElement = [[[[element.fb_query descendantsMatchingType:XCUIElementTypeAny]
                                   matchingIdentifier:name] allElementsBoundByIndex] lastObject];
    if (!childElement) {
      return FBResponseWithStatus([FBCommandStatus noSuchElementErrorWithMessage:[NSString stringWithFormat:@"'%@' identifier didn't match any elements", name]
                                                                       traceback:[NSString stringWithFormat:@"%@", NSThread.callStackSymbols]]);
    }
    return [self.class handleScrollElementToVisible:childElement withRequest:request];
  }

  NSString *const direction = request.arguments[@"direction"];
  if (direction) {
    XCUIElement *element = [self targetFromRequest:request];
    NSString *const distanceString = request.arguments[@"distance"] ?: @"1.0";
    CGFloat distance = (CGFloat)distanceString.doubleValue;
    NSString *const directionLower = direction.lowercaseString;
    if ([directionLower isEqualToString:@"up"]) {
      [element fb_scrollUpByNormalizedDistance:distance];
    } else if ([directionLower isEqualToString:@"down"]) {
      [element fb_scrollDownByNormalizedDistance:distance];
    } else if ([directionLower isEqualToString:@"left"]) {
      [element fb_scrollLeftByNormalizedDistance:distance];
    } else if ([directionLower isEqualToString:@"right"]) {
      [element fb_scrollRightByNormalizedDistance:distance];
    }
    return FBResponseWithOK();
  }

  NSString *const predicateString = request.arguments[@"predicateString"];
  if (predicateString) {
    XCUIElement *element = [self scrollSearchScopeFromRequest:request];
    NSPredicate *formattedPredicate = [NSPredicate fb_snapshotBlockPredicateWithPredicate:[NSPredicate
                                                                                           predicateWithFormat:predicateString]];
    XCUIElement *childElement = [[[[element.fb_query descendantsMatchingType:XCUIElementTypeAny]
                                   matchingPredicate:formattedPredicate] allElementsBoundByIndex] lastObject];
    if (!childElement) {
      return FBResponseWithStatus([FBCommandStatus noSuchElementErrorWithMessage:[NSString stringWithFormat:@"'%@' predicate didn't match any elements", predicateString]
                                                                       traceback:[NSString stringWithFormat:@"%@", NSThread.callStackSymbols]]);
    }
    return [self.class handleScrollElementToVisible:childElement withRequest:request];
  }

  if (request.arguments[@"toVisible"]) {
    return [self.class handleScrollElementToVisible:[self targetFromRequest:request] withRequest:request];
  }
  return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:@"Unsupported scroll type" traceback:nil]);
}

+ (id<FBResponsePayload>)handleScrollTo:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]];
  NSError *error;
  return [element fb_nativeScrollToVisibleWithError:&error]
    ? FBResponseWithOK()
    : FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description
                                                                      traceback:nil]);
}

+ (id<FBResponsePayload>)handleDrag:(FBRouteRequest *)request
{
  BOOL fast = NO;
  NSError *fastError = nil;
  if (![self getFastFlagByRequest:request fast:&fast error:&fastError]) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:fastError.localizedDescription
                                                                       traceback:nil]);
  }
  NSTimeInterval duration = [request.arguments[@"duration"] doubleValue];
  if (fast && (!isfinite(duration) || duration < 0 || duration > 10.0)) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:@"fast drag duration must be between 0 and 10 seconds"
                                                                       traceback:nil]);
  }
  XCUIElement *target = [self targetFromRequest:request];
  NSError *error;
  CGVector startOffset = CGVectorMake([request.arguments[@"fromX"] doubleValue],
                                      [request.arguments[@"fromY"] doubleValue]);
  CGVector endOffset = CGVectorMake([request.arguments[@"toX"] doubleValue],
                                    [request.arguments[@"toY"] doubleValue]);
  NSArray<XCUICoordinate *> *coordinates = [self.class gestureCoordinatesWithOffsets:
    @[[NSValue valueWithCGVector:startOffset], [NSValue valueWithCGVector:endOffset]] element:target error:&error];
  if (nil == coordinates) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
  }
  XCUICoordinate *startCoordinate = coordinates[0];
  XCUICoordinate *endCoordinate = coordinates[1];
  XCUIApplication *application = FBApplicationForElement(target);
  if (nil == application) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:@"Cannot determine the application of the drag target"
                                                                           traceback:nil]);
  }
  if (fast) {
#if TARGET_OS_TV || TARGET_OS_WATCH
    // Gesture synthesis is not available on tvOS or watchOS. The handlers are excluded from
    // tvOS at the compilation level and the category header hides these builders there, but
    // keeping the guard aligned with the header makes the contract explicit.
    return FBResponseWithStatus([FBCommandStatus unsupportedOperationErrorWithMessage:@"Fast mode is not supported on tvOS or watchOS"
                                                                           traceback:nil]);
#else
    // The same event record the confirmed path builds, dispatched without waiting for the
    // daemon to confirm it. See handleTap: for the response contract.
    XCSynthesizedEventRecord *event = [application fb_pressDragEventFromCoordinate:startCoordinate
                                                                       forDuration:duration
                                                                      toCoordinate:endCoordinate
                                                                      withVelocity:XCUIGestureVelocityDefault
                                                               thenHoldForDuration:0
                                                                             error:&error];
    if (nil == event) {
      // The client-facing message is the readable one; error.description would print the
      // NSError dump (domain, code, userInfo) into the response.
      return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.localizedDescription
                                                                             traceback:nil]);
    }
    return [self enqueueFastEvent:event name:@"drag" request:request];
#endif
  }
  // Let already queued fast events land before the confirmed gesture. This is best effort:
  // a timed-out wait must not make the confirmed path fail.
  if (![FBGestureQueue waitUntilIdleWithTimeout:[FBGestureQueue defaultWaitTimeout]]) {
    [FBLogger log:@"Timed out waiting for queued fast gestures before a confirmed drag"];
  }
  if (![application fb_pressAtCoordinate:startCoordinate
                             forDuration:duration
                    thenDragToCoordinate:endCoordinate
                            withVelocity:XCUIGestureVelocityDefault
                     thenHoldForDuration:0
                                   error:&error]) {
    // Keep the confirmed path's historical error text; clients may match it.
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description
                                                                           traceback:nil]);
  }
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleSwipe:(FBRouteRequest *)request
{
  NSString *const direction = request.arguments[@"direction"];
  if (!direction) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:@"Missing 'direction' parameter" traceback:nil]);
  }
  NSArray<NSString *> *supportedDirections = @[@"up", @"down", @"left", @"right"];
  if (![supportedDirections containsObject:direction.lowercaseString]) {
    NSString *message = [NSString stringWithFormat:@"Unsupported swipe direction '%@'. Only the following directions are supported: %@", direction, supportedDirections];
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:message
                                                                       traceback:nil]);
  }
  NSError *error;
  id target = [self targetWithXyCoordinatesFromRequest:request error:&error];
  if (nil == target) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:error.localizedDescription
                                                                       traceback:nil]);
  }
  [target fb_swipeWithDirection:direction velocity:request.arguments[@"velocity"]];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleTap:(FBRouteRequest *)request
{
  NSError *error = nil;
  NSValue *offset;
  if (![self getOffset:&offset fromRequest:request error:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:error.localizedDescription traceback:nil]);
  }
  return [self tapElement:[self targetFromRequest:request] offset:offset request:request];
}

+ (id<FBResponsePayload>)tapElement:(XCUIElement *)element
                            offset:(nullable NSValue *)offset
                           request:(nullable FBRouteRequest *)request
{
  NSError *error = nil;
  BOOL fast = NO;
  if (nil != request && ![self getFastFlagByRequest:request fast:&fast error:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:error.localizedDescription
                                                                       traceback:nil]);
  }
#if !TARGET_OS_TV && !TARGET_OS_WATCH
  if (fast && nil != FBConfiguration.sharedInstance.currentDisplayId) {
    return FBResponseWithStatus([FBCommandStatus unsupportedOperationErrorWithMessage:@"fast taps are not supported while a display is selected; omit fast to use the Duo hosted-display path"
                                                                           traceback:nil]);
  }
#endif
#if !TARGET_OS_WATCH
  if (!fast) {
    switch ([FBDuoElementTap tapHostedElement:element offset:offset error:&error]) {
      case FBHostedTapDelivered:
        return FBResponseWithOK();
      case FBHostedTapFailed:
      default:
        return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.localizedDescription traceback:nil]);
      case FBHostedTapUseNative:
        break;
    }
  }
#endif
  if (fast && nil == offset && element.elementType != XCUIElementTypeApplication) {
    return FBResponseWithStatus([FBCommandStatus unsupportedOperationErrorWithMessage:@"fast element taps are not supported; pass x/y or omit 'fast'"
                                                                           traceback:nil]);
  }
  id target = [self gestureTargetForElement:element offset:offset error:&error];
  if (nil == target) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:error.localizedDescription
                                                                       traceback:nil]);
  }
  if (!fast) {
    // Wait for queued fast gestures without running this one on the queue's thread.
    if (![FBGestureQueue waitUntilIdleWithTimeout:[FBGestureQueue defaultWaitTimeout]]) {
      [FBLogger log:@"Timed out waiting for queued fast gestures before a confirmed tap"];
    }
    [target tap];
    return FBResponseWithOK();
  }

#if TARGET_OS_TV || TARGET_OS_WATCH
  // Gesture synthesis is not available on tvOS or watchOS. Handlers are excluded from tvOS at
  // the compilation level; this guard matches the category header on both platforms.
  return FBResponseWithStatus([FBCommandStatus unsupportedOperationErrorWithMessage:@"Fast mode is not supported on tvOS or watchOS"
                                                                         traceback:nil]);
#else
  // Opt-in fast mode: the event is queued and the reply is sent without waiting for XCTest
  // to confirm it, so the touch has not landed when the caller reads this response. Callers
  // that need proof of delivery have to observe the screen instead.
  NSError *eventError = nil;
  XCSynthesizedEventRecord *event = [self getFastTapEventByTarget:target error:&eventError];
  if (nil == event) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:eventError.localizedDescription
                                                                           traceback:nil]);
  }
  return [self enqueueFastEvent:event name:@"tap" request:request];
#endif
}

#if !TARGET_OS_TV && !TARGET_OS_WATCH
+ (nullable XCSynthesizedEventRecord *)getFastTapEventByTarget:(id)target
                                                          error:(NSError **)error
{
  XCUICoordinate *coordinate = [target isKindOfClass:XCUICoordinate.class]
    ? (XCUICoordinate *)target
    : [(XCUIElement *)target coordinateWithNormalizedOffset:CGVectorMake(0.5, 0.5)];
  CGPoint point = coordinate.screenPoint;
  if (!isfinite(point.x) || !isfinite(point.y)) {
    [[[FBErrorBuilder builder] withDescription:@"Cannot resolve the on-screen position of the tap target. Make sure it is visible and idle, then retry"] buildError:error];
    return nil;
  }
  XCUIElement *anchor = coordinate.referencedElement ?: (XCUIElement *)target;
  XCUIApplication *application = FBApplicationForElement(anchor);
  if (nil == application) {
    [[[FBErrorBuilder builder] withDescription:@"Cannot determine the application of the tap target"] buildError:error];
    return nil;
  }
  long long displayID = [coordinate fb_displayID];
  return [XCUIApplication fb_tapEventFromPoint:point
                                     displayID:displayID
                          interfaceOrientation:application.interfaceOrientation];
}
#endif

+ (id<FBResponsePayload>)enqueueFastEvent:(XCSynthesizedEventRecord *)event
                                     name:(NSString *)name
                                  request:(FBRouteRequest *)request
{
  NSError *gestureIdError = nil;
  NSString *gestureId = nil;
  if (![self getGestureIdByRequest:request gestureId:&gestureId error:&gestureIdError]) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:gestureIdError.localizedDescription
                                                                       traceback:nil]);
  }
  FBGestureEnqueueResult result = [FBGestureQueue enqueueEvent:event name:name gestureId:gestureId];
  return [self responseForGestureEnqueueResult:result gestureId:gestureId];
}

+ (BOOL)getFastFlagByRequest:(FBRouteRequest *)request
                         fast:(BOOL *)fast
                        error:(NSError **)error
{
  id value = request.arguments[@"fast"];
  if (nil == value) {
    *fast = NO;
    return YES;
  }
  if (![value isKindOfClass:NSNumber.class]) {
    [[[FBErrorBuilder builder] withDescription:@"fast must be a boolean"] buildError:error];
    return NO;
  }
  *fast = ((NSNumber *)value).boolValue;
  return YES;
}

+ (BOOL)getGestureIdByRequest:(FBRouteRequest *)request
                     gestureId:(NSString **)gestureId
                         error:(NSError **)error
{
  id value = request.arguments[@"gestureId"];
  if (nil == value) {
    *gestureId = nil;
    return YES;
  }
  if (![value isKindOfClass:NSString.class]) {
    [[[FBErrorBuilder builder] withDescription:@"gestureId must be a string"] buildError:error];
    return NO;
  }
  if (((NSString *)value).length > 128) {
    [[[FBErrorBuilder builder] withDescription:@"gestureId must be at most 128 characters"] buildError:error];
    return NO;
  }
  *gestureId = (NSString *)value;
  return YES;
}

+ (id<FBResponsePayload>)responseForGestureEnqueueResult:(FBGestureEnqueueResult)result
                                                gestureId:(NSString *)gestureId
{
  switch (result) {
    case FBGestureEnqueueResultQueued:
      return FBResponseWithOK();
    case FBGestureEnqueueResultDuplicateGestureId:
      return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:
        [NSString stringWithFormat:@"gestureId '%@' is already in use", gestureId]
                                                                       traceback:nil]);
    case FBGestureEnqueueResultQueueFull:
      return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:
        @"Too many fast gestures are already queued. Wait for them to finish, then retry"
                                                                           traceback:nil]);
    case FBGestureEnqueueResultUnavailable:
      return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:
        @"A previous fast gesture is still stuck; restart WebDriverAgent before sending more"
                                                                           traceback:nil]);
    default:
      return FBResponseWithStatus([FBCommandStatus unknownErrorWithMessage:@"Unexpected gesture queue result"
                                                                 traceback:nil]);
  }
}

+ (id<FBResponsePayload>)handlePinch:(FBRouteRequest *)request
{
  XCUIElement *element = [self targetFromRequest:request];
  CGFloat scale = (CGFloat)[request.arguments[@"scale"] doubleValue];
  CGFloat velocity = (CGFloat)[request.arguments[@"velocity"] doubleValue];
  [element pinchWithScale:scale velocity:velocity];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleRotate:(FBRouteRequest *)request
{
  XCUIElement *element = [self targetFromRequest:request];
  CGFloat rotation = (CGFloat)[request.arguments[@"rotation"] doubleValue];
  CGFloat velocity = (CGFloat)[request.arguments[@"velocity"] doubleValue];
  [element rotate:rotation withVelocity:velocity];
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleForceTouch:(FBRouteRequest *)request
{
  XCUIElement *element = [self targetFromRequest:request];
  NSNumber *pressure = request.arguments[@"pressure"];
  NSNumber *duration = request.arguments[@"duration"];
  NSNumber *x = request.arguments[@"x"];
  NSNumber *y = request.arguments[@"y"];
  NSValue *hitPoint = (nil == x || nil == y)
    ? nil
    : [NSValue valueWithCGPoint:CGPointMake((CGFloat)[x doubleValue], (CGFloat)[y doubleValue])];
  NSError *error;
  BOOL didSucceed = [element fb_forceTouchCoordinate:hitPoint
                                            pressure:pressure
                                            duration:duration
                                               error:&error];
  return didSucceed
    ? FBResponseWithOK()
    : FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description
                                                                    traceback:nil]);
}
#endif

+ (id<FBResponsePayload>)handleKeys:(FBRouteRequest *)request
{
  NSString *textToType = [request.arguments[@"value"] componentsJoinedByString:@""];
  NSUInteger frequency = [request.arguments[@"frequency"] unsignedIntegerValue] ?: FBConfiguration.sharedInstance.maxTypingFrequency;
  NSError *error;
#if TARGET_OS_IOS
  NSTimeInterval keyboardWait = FBConfiguration.sharedInstance.keyboardWaitTimeout;
  if (keyboardWait > 0) {
    XCUIApplication *application = request.session.activeApplication ?: XCUIApplication.fb_activeApplication;
    FBWaitForHittableKey(application, keyboardWait);
  }
#endif
  if (!FBTypeText(textToType, frequency, &error)) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description
                                                                           traceback:nil]);
  }
  return FBResponseWithOK();
}

+ (id<FBResponsePayload>)handleGetWindowSize:(FBRouteRequest *)request
{
  return [self windowGeometryForRequest:request includeOrigin:NO];
}

+ (id<FBResponsePayload>)handleGetWindowRect:(FBRouteRequest *)request
{
  return [self windowGeometryForRequest:request includeOrigin:YES];
}

+ (id<FBResponsePayload>)windowGeometryForRequest:(FBRouteRequest *)request includeOrigin:(BOOL)includeOrigin
{
  XCUIApplication *app = request.session.activeApplication ?: XCUIApplication.fb_activeApplication;
#if TARGET_OS_TV || TARGET_OS_WATCH
  CGRect frame = app.wdFrame;
#else
  NSError *error = nil;
  FBGestureCoordinateContext *context = [FBGestureCoordinateContext contextWithDisplayRequired:YES error:&error];
  if (nil == context && FBConfiguration.sharedInstance.currentDisplayId != nil) {
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:error.localizedDescription
                                                                       traceback:nil]);
  }
  // Older runtimes may not support display enumeration. Preserve default-session geometry.
  CGRect frame = context == nil ? app.wdFrame : [context windowFrameForApplication:app error:&error];
  if (CGRectIsNull(frame)) {
    return FBResponseWithUnknownError(error);
  }
  frame.size = FBAdjustDimensionsForApplication(frame.size, app.interfaceOrientation);
#endif
  NSMutableDictionary *geometry = [@{@"width": @(frame.size.width), @"height": @(frame.size.height)} mutableCopy];
  if (includeOrigin) {
    geometry[@"x"] = @(frame.origin.x);
    geometry[@"y"] = @(frame.origin.y);
  }
  return FBResponseWithObject(geometry);
}

+ (id<FBResponsePayload>)handleElementScreenshot:(FBRouteRequest *)request
{
  @autoreleasepool {
    FBElementCache *elementCache = request.session.elementCache;
    XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]
                                        checkStaleness:YES];
    NSData *screenshotData = nil;
    @autoreleasepool {
      screenshotData = [element.screenshot PNGRepresentation];
      if (nil == screenshotData) {
        NSString *errMsg = [NSString stringWithFormat:@"Cannot take a screenshot of %@", element.description];
        return FBResponseWithStatus([FBCommandStatus unableToCaptureScreenErrorWithMessage:errMsg
                                                                                traceback:nil]);
      }
    }
    NSString *screenshot = [screenshotData base64EncodedStringWithOptions:(NSDataBase64EncodingOptions)0];
    screenshotData = nil;
    return FBResponseWithObject(screenshot);
  }
}


#if !TARGET_OS_TV
static const CGFloat DEFAULT_PICKER_OFFSET = (CGFloat)0.2;
static const NSInteger DEFAULT_MAX_PICKER_ATTEMPTS = 25;


+ (id<FBResponsePayload>)handleWheelSelect:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  XCUIElement *element = [elementCache elementForUUID:(NSString *)request.parameters[@"uuid"]
                                       checkStaleness:YES];
  if ([element elementType] != XCUIElementTypePickerWheel) {
    NSString *errMsg = [NSString stringWithFormat:@"The element is expected to be a valid Picker Wheel control. '%@' was given instead", element.wdType];
    return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:errMsg
                                                                       traceback:[NSString stringWithFormat:@"%@", NSThread.callStackSymbols]]);
  }
  NSString* order = [request.arguments[@"order"] lowercaseString];
  CGFloat offset = DEFAULT_PICKER_OFFSET;
  if (request.arguments[@"offset"]) {
    offset = (CGFloat)[request.arguments[@"offset"] doubleValue];
    if (offset <= 0.0 || offset > 0.5) {
      NSString *errMsg = [NSString stringWithFormat:@"'offset' value is expected to be in range (0.0, 0.5]. '%@' was given instead", request.arguments[@"offset"]];
      return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:errMsg
                                                                         traceback:[NSString stringWithFormat:@"%@", NSThread.callStackSymbols]]);
    }
  }
  NSNumber *maxAttempts = request.arguments[@"maxAttempts"] ?: @(DEFAULT_MAX_PICKER_ATTEMPTS);
  NSString *expectedValue = request.arguments[@"value"];
  NSInteger attempt = 0;
  while (attempt < [maxAttempts integerValue]) {
    BOOL isSuccessful = false;
    NSError *error;
    if ([order isEqualToString:@"next"]) {
      isSuccessful = [element fb_selectNextOptionWithOffset:offset error:&error];
    } else if ([order isEqualToString:@"previous"]) {
      isSuccessful = [element fb_selectPreviousOptionWithOffset:offset error:&error];
    } else {
      NSString *errMsg = [NSString stringWithFormat:@"Only 'previous' and 'next' order values are supported. '%@' was given instead", request.arguments[@"order"]];
      return FBResponseWithStatus([FBCommandStatus invalidArgumentErrorWithMessage:errMsg
                                                                         traceback:[NSString stringWithFormat:@"%@", NSThread.callStackSymbols]]);
    }
    if (!isSuccessful) {
      return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description traceback:nil]);
    }
    if (nil == expectedValue || [element.wdValue isEqualToString:expectedValue]) {
      return FBResponseWithOK();
    }
    attempt++;
  }
  NSString *errMsg = [NSString stringWithFormat:@"Cannot select the expected picker wheel value '%@' after %ld attempts", expectedValue, attempt];
  return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:errMsg traceback:nil]);
}

#pragma mark - Helpers

+ (id<FBResponsePayload>)handleScrollElementToVisible:(XCUIElement *)element withRequest:(FBRouteRequest *)request
{
  NSError *error;
  if (!element.exists) {
    return FBResponseWithStatus([FBCommandStatus elementNotVisibleErrorWithMessage:@"Can't scroll to element that does not exist" traceback:[NSString stringWithFormat:@"%@", NSThread.callStackSymbols]]);
  }
  if (![element fb_scrollToVisibleWithError:&error]) {
    return FBResponseWithStatus([FBCommandStatus invalidElementStateErrorWithMessage:error.description
                                                                           traceback:[NSString stringWithFormat:@"%@", NSThread.callStackSymbols]]);
  }
  return FBResponseWithOK();
}

/**
 Returns gesture coordinate for the element based on absolute coordinate

 @param offset absolute screen offset for the given application
 @param element the element instance to perform the gesture on
 @param error Error instance if any
 @return translated gesture coordinates ready to be passed to XCUICoordinate methods, or
 nil if the element is not visible on the screen
 */
+ (nullable XCUICoordinate *)gestureCoordinateWithOffset:(CGVector)offset
                                                  element:(XCUIElement *)element
                                                    error:(NSError **)error
{
  return [self gestureCoordinatesWithOffsets:@[[NSValue valueWithCGVector:offset]] element:element error:error].firstObject;
}

+ (nullable FBGestureCoordinateResolver)gestureCoordinateResolverForElement:(XCUIElement *)element
                                                                    error:(NSError **)error
{
  BOOL isApplication = element.elementType == XCUIElementTypeApplication;
#if TARGET_OS_WATCH
  // Preserve watchOS application-root coordinates and selected-display validation.
  if (isApplication && nil == [FBScreen currentScreenWithError:error]) {
    return nil;
  }
#else
  if (isApplication) {
    FBGestureCoordinateContext *context = [FBGestureCoordinateContext contextWithDisplayRequired:YES error:error];
    if (nil == context) {
      return nil;
    }
    return ^XCUICoordinate *(CGVector offset, NSError **coordinateError) {
      return [context coordinateWithApplication:element offset:offset error:coordinateError];
    };
  }
#endif
  return ^XCUICoordinate *(CGVector offset, NSError **coordinateError) {
    return FBCoordinateWithAnchorOffset(element, CGVectorMake(0, 0), offset, coordinateError);
  };
}

+ (nullable NSArray<XCUICoordinate *> *)gestureCoordinatesWithOffsets:(NSArray<NSValue *> *)offsets
                                                            element:(XCUIElement *)element
                                                              error:(NSError **)error
{
  FBGestureCoordinateResolver resolveCoordinate = [self gestureCoordinateResolverForElement:element error:error];
  if (nil == resolveCoordinate) {
    return nil;
  }
  NSMutableArray<XCUICoordinate *> *coordinates = [NSMutableArray arrayWithCapacity:offsets.count];
  for (NSValue *value in offsets) {
    XCUICoordinate *coordinate = resolveCoordinate(value.CGVectorValue, error);
    if (nil == coordinate) {
      return nil;
    }
    [coordinates addObject:coordinate];
  }
  return coordinates.copy;
}

/**
 Returns either coordinates or the target element for the given request that expects 'x' and 'y' coordannates

 @param request HTTP request object
 @param error Error instance if any
 @return Either XCUICoordinate or XCUIElement instance. nil if the input data is invalid
 */
+ (nullable id)targetWithXyCoordinatesFromRequest:(FBRouteRequest *)request error:(NSError **)error
{
  NSValue *offset;
  if (![self getOffset:&offset fromRequest:request error:error]) {
    return nil;
  }
  return [self gestureTargetForElement:[self targetFromRequest:request] offset:offset error:error];
}

+ (BOOL)getOffset:(NSValue **)offset fromRequest:(FBRouteRequest *)request error:(NSError **)error
{
  NSNumber *x = request.arguments[@"x"];
  NSNumber *y = request.arguments[@"y"];
  if ((x == nil) != (y == nil)) {
    [[[FBErrorBuilder builder] withDescription:@"Both x and y coordinates must be provided"] buildError:error];
    return NO;
  }
  *offset = x == nil ? nil : [NSValue valueWithCGPoint:CGPointMake(x.doubleValue, y.doubleValue)];
  return YES;
}

+ (nullable id)gestureTargetForElement:(XCUIElement *)element offset:(nullable NSValue *)offset error:(NSError **)error
{
  if (offset == nil) {
    return element;
  }
  CGPoint point = offset.CGPointValue;
  return [self gestureCoordinateWithOffset:CGVectorMake(point.x, point.y) element:element error:error];
}

/**
 Returns the target element for the given request

 @param request HTTP request object
 @return Matching XCUIElement instance
 */
+ (XCUIElement *)targetFromRequest:(FBRouteRequest *)request
{
  FBElementCache *elementCache = request.session.elementCache;
  NSString *elementUuid = (NSString *)request.parameters[@"uuid"];
  return nil == elementUuid
    ? request.session.activeApplication
    : [elementCache elementForUUID:elementUuid checkStaleness:YES];
}

#endif

@end

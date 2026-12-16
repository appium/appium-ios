/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import <XCTest/XCTest.h>

#import "FBDebugCommands.h"
#import "FBDisplayGeometry.h"
#import "FBResponsePayload.h"
#import "FBRouteRequest-Private.h"
#import "FBSnapshotTreeDouble.h"
#import "FBXCElementSnapshotWrapper.h"
#import "RouteResponse.h"
#import "XCTestPrivateSymbols.h"
#import "XCUIApplication+FBHelpers.h"
#import "XCUIElement+FBWebDriverAttributes.h"

@interface XCUIApplication (FBHelpersUnitTests)
+ (NSDictionary *)dictionaryForElement:(id<FBXCElementSnapshot>)snapshot
                      displaySnapshots:(FBDisplaySnapshotMap *)displaySnapshots
                             recursive:(BOOL)recursive
                    excludedAttributes:(NSSet<NSString *> *)excludedAttributes;
+ (NSDictionary *)accessibilityInfoForElement:(id<FBXCElementSnapshot>)snapshot
                             displaySnapshots:(FBDisplaySnapshotMap *)displaySnapshots
                                  includeRect:(BOOL)includeRect;
@end

@interface FBDebugCommands (FBDebugCommandsUnitTests)
+ (id<FBResponsePayload>)handleGetAccessibleSourceCommand:(FBRouteRequest *)request;
@end

@interface FBTestAccessibleSourceApplication : NSObject
@property (nonatomic, assign) NSUInteger callCount;
@property (nonatomic, assign) BOOL lastIncludeRect;
- (NSDictionary *)fb_accessibilityTreeWithRect:(BOOL)includeRect;
@end

@implementation FBTestAccessibleSourceApplication
- (NSDictionary *)fb_accessibilityTreeWithRect:(BOOL)includeRect
{
  self.callCount++;
  self.lastIncludeRect = includeRect;
  return @{@"includeRect": @(includeRect)};
}
@end

@interface FBTestAccessibleSourceSession : NSObject
@property (nonatomic, strong) id activeApplication;
@end

@implementation FBTestAccessibleSourceSession
@end

@interface XCUIApplicationHelpersTests : XCTestCase
@end

@implementation XCUIApplicationHelpersTests

// Seeds AX attributes so serialization never hits a live accessibility fetch
- (FBSnapshotTreeDouble *)snapshotWithType:(XCUIElementType)type
                                     label:(NSString *)label
                                     frame:(CGRect)frame
                                  children:(NSArray<FBSnapshotTreeDouble *> *)children
{
  FBSnapshotTreeDouble *snapshot = [FBSnapshotTreeDouble type:type label:label children:children];
  snapshot.identifier = label;
  snapshot.frame = frame;
  snapshot.additionalAttributes[FB_XCAXAIsElementAttribute] = @YES;
  snapshot.additionalAttributes[FB_XCAXAIsVisibleAttribute] = @YES;
  snapshot.additionalAttributes[FB_XCAXACustomActionsAttribute] = @"Custom Action 1,Custom Action 2";
  return snapshot;
}

- (FBSnapshotTreeDouble *)sampleTree
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Button"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *text = [self snapshotWithType:XCUIElementTypeStaticText label:@"Label"
                                                frame:CGRectMake(10, 80, 100, 20) children:nil];
  FBSnapshotTreeDouble *group = [self snapshotWithType:XCUIElementTypeOther label:@"Group"
                                                 frame:CGRectMake(0, 10, 200, 200) children:@[button, text]];
  return [self snapshotWithType:XCUIElementTypeWindow label:@"Root"
                          frame:CGRectMake(0, 0, 390, 844) children:@[group]];
}

- (void)visitNodes:(NSDictionary *)tree block:(void (^)(NSDictionary *node))block
{
  block(tree);
  for (NSDictionary *child in tree[@"children"]) {
    [self visitNodes:child block:block];
  }
}

- (NSDictionary *)findNodeNamed:(NSString *)name inTree:(NSDictionary *)tree
{
  __block NSDictionary *result = nil;
  [self visitNodes:tree block:^(NSDictionary *node) {
    if (nil == result && [node[@"name"] isEqual:name]) {
      result = node;
    }
  }];
  return result;
}

- (void)testJSONGeometryUsesDisplayCounterpart
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Alerts"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *window = [self snapshotWithType:XCUIElementTypeWindow label:@"Window"
                                                  frame:CGRectMake(0, 0, 390, 844) children:nil];
  FBDisplaySnapshotMap *matches = [NSMapTable strongToStrongObjectsMapTable];
  [matches setObject:window forKey:button];

  NSDictionary *node = [XCUIApplication dictionaryForElement:button displaySnapshots:matches recursive:NO excludedAttributes:nil];
  FBXCElementSnapshotWrapper *geometry = [FBXCElementSnapshotWrapper ensureWrapped:window];
  XCTAssertEqualObjects(node[@"rect"], geometry.wdRect);
  XCTAssertEqualObjects(node[@"rect"], (@{@"x": @0, @"y": @0, @"width": @390, @"height": @844}));
  XCTAssertEqualObjects(node[@"frame"], NSStringFromCGRect(geometry.wdFrame));
  XCTAssertEqualObjects(node[@"nativeFrame"], NSStringFromCGRect(CGRectMake(10, 20, 100, 40)));

  // Without a counterpart the node's own geometry is used
  NSDictionary *own = [XCUIApplication dictionaryForElement:button displaySnapshots:nil recursive:NO excludedAttributes:nil];
  XCTAssertEqualObjects(own[@"rect"], (@{@"x": @10, @"y": @20, @"width": @100, @"height": @40}));
  XCTAssertEqualObjects(own[@"frame"], NSStringFromCGRect(CGRectMake(10, 20, 100, 40)));
  XCTAssertEqualObjects(own[@"nativeFrame"], node[@"nativeFrame"]);
}

- (void)testApplicationTreeAttributesFiltering
{
  FBSnapshotTreeDouble *root = [self sampleTree];
  NSDictionary *full = [XCUIApplication dictionaryForElement:root displaySnapshots:nil recursive:YES excludedAttributes:nil];
  __block NSUInteger nodesCount = 0;
  [self visitNodes:full block:^(NSDictionary *node) {
    nodesCount++;
    XCTAssertNotNil(node[@"isVisible"], @"'isVisible' must be present without exclusions");
  }];
  XCTAssertEqual(nodesCount, 4u);

  NSDictionary *filtered = [XCUIApplication dictionaryForElement:root
                                                displaySnapshots:nil
                                                       recursive:YES
                                              excludedAttributes:[NSSet setWithObject:@"visible"]];
  nodesCount = 0;
  [self visitNodes:filtered block:^(NSDictionary *node) {
    nodesCount++;
    XCTAssertNil(node[@"isVisible"], @"'isVisible' must be excluded from every node");
    for (NSString *key in @[@"isEnabled", @"isAccessible", @"isNativeAccessibilityElement", @"isFocused",
                            @"traits", @"nativeFrame", @"customActions", @"frame", @"rect", @"type", @"name"]) {
      XCTAssertTrue([node.allKeys containsObject:key], @"'%@' must remain", key);
    }
  }];
  XCTAssertEqual(nodesCount, 4u);
}

- (void)testCustomActionsInJSONTree
{
  FBSnapshotTreeDouble *root = [self sampleTree];
  NSDictionary *tree = [XCUIApplication dictionaryForElement:root displaySnapshots:nil recursive:YES excludedAttributes:nil];
  __block NSUInteger nodesCount = 0;
  __block NSUInteger customActionsCount = 0;
  [self visitNodes:tree block:^(NSDictionary *node) {
    nodesCount++;
    if (nil != node[@"customActions"]) {
      customActionsCount++;
    }
  }];
  XCTAssertEqual(nodesCount, 4u);
  XCTAssertEqual(customActionsCount, nodesCount);
  XCTAssertEqualObjects([self findNodeNamed:@"Button" inTree:tree][@"customActions"], @"Custom Action 1,Custom Action 2");

  tree = [XCUIApplication dictionaryForElement:root
                              displaySnapshots:nil
                                     recursive:YES
                            excludedAttributes:[NSSet setWithObject:@"customActions"]];
  XCTAssertNotNil([self findNodeNamed:@"Button" inTree:tree]);
  nodesCount = 0;
  customActionsCount = 0;
  [self visitNodes:tree block:^(NSDictionary *node) {
    nodesCount++;
    if (nil != node[@"customActions"]) {
      customActionsCount++;
    }
  }];
  XCTAssertEqual(nodesCount, 4u);
  XCTAssertEqual(customActionsCount, 0u);
}

- (void)testAccessibilityTreeRectInclusion
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Button"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *text = [self snapshotWithType:XCUIElementTypeStaticText label:@"Label"
                                                frame:CGRectMake(10, 80, 100, 20) children:nil];
  FBSnapshotTreeDouble *hidden = [self snapshotWithType:XCUIElementTypeButton label:@"Hidden"
                                                  frame:CGRectMake(0, 0, 50, 50) children:nil];
  hidden.additionalAttributes[FB_XCAXAIsVisibleAttribute] = @NO;

  FBSnapshotTreeDouble *container = [self snapshotWithType:XCUIElementTypeOther label:@"Container"
                                                     frame:CGRectMake(0, 10, 200, 200)
                                                  children:@[button, text, hidden]];
  container.additionalAttributes[FB_XCAXAIsElementAttribute] = @NO;

  FBSnapshotTreeDouble *root = [self snapshotWithType:XCUIElementTypeWindow label:@"Root"
                                                frame:CGRectMake(0, 0, 390, 844)
                                             children:@[container]];
  root.additionalAttributes[FB_XCAXAIsElementAttribute] = @NO;

  FBSnapshotTreeDouble *containerCounterpart = [self snapshotWithType:XCUIElementTypeOther label:@"Container"
                                                                frame:CGRectMake(400, 10, 200, 200)
                                                             children:nil];
  FBDisplaySnapshotMap *displaySnapshots = [NSMapTable strongToStrongObjectsMapTable];
  [displaySnapshots setObject:containerCounterpart forKey:container];

  NSDictionary *treeWithoutRect = [XCUIApplication accessibilityInfoForElement:root
                                                              displaySnapshots:displaySnapshots
                                                                   includeRect:NO];
  XCTAssertNotNil(treeWithoutRect);
  XCTAssertNil([self findNodeNamed:@"Hidden" inTree:treeWithoutRect]);
  [self visitNodes:treeWithoutRect block:^(NSDictionary *node) {
    XCTAssertNil(node[@"rect"], @"'rect' must be omitted when includeRect is NO");
  }];

  NSDictionary *treeWithRect = [XCUIApplication accessibilityInfoForElement:root
                                                           displaySnapshots:displaySnapshots
                                                                includeRect:YES];
  NSDictionary *sourceTree = [XCUIApplication dictionaryForElement:root
                                                  displaySnapshots:displaySnapshots
                                                         recursive:YES
                                                excludedAttributes:nil];
  XCTAssertNotNil(treeWithRect);
  XCTAssertNil([self findNodeNamed:@"Hidden" inTree:treeWithRect]);
  XCTAssertEqualObjects([self findNodeNamed:@"Container" inTree:treeWithRect][@"rect"],
                        (@{@"x": @400, @"y": @10, @"width": @200, @"height": @200}));
  [self visitNodes:treeWithRect block:^(NSDictionary *node) {
    XCTAssertNotNil(node[@"rect"], @"'rect' must be present when includeRect is YES");
    NSDictionary *sourceNode = [self findNodeNamed:node[@"name"] inTree:sourceTree];
    XCTAssertEqualObjects(node[@"rect"], sourceNode[@"rect"],
                          @"'rect' must match /source for '%@'", node[@"name"]);
  }];
}

- (void)testAccessibilityTreeGeometryUsesDisplayCounterpart
{
  FBSnapshotTreeDouble *button = [self snapshotWithType:XCUIElementTypeButton label:@"Alerts"
                                                  frame:CGRectMake(10, 20, 100, 40) children:nil];
  FBSnapshotTreeDouble *window = [self snapshotWithType:XCUIElementTypeWindow label:@"Window"
                                                  frame:CGRectMake(0, 0, 390, 844) children:nil];
  FBDisplaySnapshotMap *matches = [NSMapTable strongToStrongObjectsMapTable];
  [matches setObject:window forKey:button];

  NSDictionary *sourceNode = [XCUIApplication dictionaryForElement:button
                                                  displaySnapshots:matches
                                                         recursive:NO
                                                excludedAttributes:nil];
  NSDictionary *accessibleNode = [XCUIApplication accessibilityInfoForElement:button
                                                             displaySnapshots:matches
                                                                  includeRect:YES];
  XCTAssertEqualObjects(accessibleNode[@"rect"], sourceNode[@"rect"]);
  XCTAssertEqualObjects(accessibleNode[@"rect"], (@{@"x": @0, @"y": @0, @"width": @390, @"height": @844}));

  NSDictionary *withoutRect = [XCUIApplication accessibilityInfoForElement:button
                                                          displaySnapshots:matches
                                                               includeRect:NO];
  XCTAssertNil(withoutRect[@"rect"]);
}

- (NSDictionary *)accessibleSourceResponseWithParameters:(NSDictionary *)parameters
                                             application:(FBTestAccessibleSourceApplication *)app
{
  FBTestAccessibleSourceSession *session = [FBTestAccessibleSourceSession new];
  session.activeApplication = app;
  FBRouteRequest *request = [FBRouteRequest routeRequestWithURL:[NSURL URLWithString:@"http://localhost:8100/wda/accessibleSource"]
                                                     parameters:parameters
                                                      arguments:@{}];
  request.session = (FBSession *)session;
  RouteResponse *response = [RouteResponse new];
  [[FBDebugCommands handleGetAccessibleSourceCommand:request] dispatchWithResponse:response];
  return [NSJSONSerialization JSONObjectWithData:response.responseData options:0 error:nil];
}

- (void)testAccessibleSourceCommandIncludeRectParsing
{
  for (NSDictionary *params in @[@{}, @{@"include_rect": @"true"}, @{@"include_rect": @"TRUE"}, @{@"include_rect": @"1"}]) {
    FBTestAccessibleSourceApplication *app = [FBTestAccessibleSourceApplication new];
    NSDictionary *body = [self accessibleSourceResponseWithParameters:params application:app];
    XCTAssertEqual(app.callCount, 1u);
    XCTAssertTrue(app.lastIncludeRect);
    XCTAssertEqualObjects(body[@"value"], @{@"includeRect": @YES});
  }

  for (NSDictionary *params in @[@{@"include_rect": @"false"}, @{@"include_rect": @"FALSE"}, @{@"include_rect": @"0"}]) {
    FBTestAccessibleSourceApplication *app = [FBTestAccessibleSourceApplication new];
    NSDictionary *body = [self accessibleSourceResponseWithParameters:params application:app];
    XCTAssertEqual(app.callCount, 1u);
    XCTAssertFalse(app.lastIncludeRect);
    XCTAssertEqualObjects(body[@"value"], @{@"includeRect": @NO});
  }

  for (NSString *invalid in @[@"", @"yes", @"True ", @"2"]) {
    FBTestAccessibleSourceApplication *app = [FBTestAccessibleSourceApplication new];
    NSDictionary *body = [self accessibleSourceResponseWithParameters:@{@"include_rect": invalid} application:app];
    XCTAssertEqual(app.callCount, 0u);
    XCTAssertEqualObjects(body[@"value"][@"error"], @"invalid argument");
  }
}

@end

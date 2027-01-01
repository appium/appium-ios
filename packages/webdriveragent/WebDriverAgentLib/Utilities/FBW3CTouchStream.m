#import "FBW3CTouchStream.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import <dlfcn.h>

#import "FBGestureCoordinateContext.h"
#import "FBXCTestDaemonsProxy.h"
#import "XCPointerEvent.h"
#import "XCPointerEventPath.h"
#import "XCSynthesizedEventRecord.h"
#import "XCUIScreen.h"

@implementation FBTouchStep
@end

@protocol FBTouchStream <NSObject>
+ (instancetype)eventStreamWithEventActions:(void (^)(id<FBTouchStream>))actions;
- (CGSize)screenSize;
- (void)advanceTime:(NSTimeInterval)duration;
- (void)moveToPoints:(CGPoint *)points touchCount:(NSUInteger)count duration:(NSTimeInterval)duration;
- (void)touchDownAtPoints:(CGPoint *)points touchCount:(NSUInteger)count;
- (void)liftUpAtPoints:(CGPoint *)points touchCount:(NSUInteger)count;
- (NSData *)dataRepresentation;
@end

static Class<FBTouchStream> FBTouchStreamClass(void)
{
  if (@available(iOS 17.0, *)) {
    static Class stream;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
      // NSBundle can miss the executable on the iOS 27.0 simulator.
      dlopen("/System/Library/PrivateFrameworks/Recap.framework/Recap", RTLD_LAZY);
      Class cls = NSClassFromString(@"RCPSyntheticEventStream");
      if ([cls respondsToSelector:@selector(eventStreamWithEventActions:)]
          && [cls instancesRespondToSelector:@selector(screenSize)]
          && [cls instancesRespondToSelector:@selector(advanceTime:)]
          && [cls instancesRespondToSelector:@selector(dataRepresentation)]
          && [XCSynthesizedEventRecord instancesRespondToSelector:@selector(initWithName:displayID:interfaceOrientation:)]
          && [XCPointerEventPath instancesRespondToSelector:@selector(initForEventStream:frame:speed:)]) {
        stream = cls;
      }
    });
    return stream;
  }
  return Nil;
}

static XCSynthesizedEventRecord *FBTouchStreamRecord(XCUIScreen *screen,
                                                     void (^compose)(id<FBTouchStream>, CGAffineTransform))
{
  Class<FBTouchStream> cls = FBTouchStreamClass();
  if (!cls) {
    return nil;
  }
  // XCUICoordinate.screenPoint already uses portrait screen coordinates.
  // The stream can still report the cover size on an open Duo. Normalize
  // against the selected panel, then play in its full portrait frame.
  CGSize pixels = screen.bounds.size;
  CGFloat scale = screen.scale;
  if (scale <= 0 || pixels.width <= 0 || pixels.height <= 0) {
    return nil;
  }
  CGSize target = CGSizeMake(MIN(pixels.width, pixels.height) / scale, MAX(pixels.width, pixels.height) / scale);
  __block BOOL composed = NO;
  id<FBTouchStream> stream = [cls eventStreamWithEventActions:^(id<FBTouchStream> composer) {
    CGSize size = composer.screenSize;
    if (size.width <= 0 || size.height <= 0) {
      return;
    }
    CGAffineTransform transform = CGAffineTransformMakeScale(size.width / target.width, size.height / target.height);
    compose(composer, transform);
    composed = YES;
  }];
  if (!composed) {
    return nil;
  }
  NSData *data = stream.dataRepresentation;
  if (data.length == 0) {
    return nil;
  }
  XCPointerEventPath *path = [[XCPointerEventPath alloc] initForEventStream:data
                                                                    frame:(CGRect){CGPointZero, target}
                                                                    speed:1];
  if (!path) {
    return nil;
  }
  XCSynthesizedEventRecord *result = [[XCSynthesizedEventRecord alloc] initWithName:@"W3C touch stream"
                                                                         displayID:(unsigned long long)screen.displayID
                                                              interfaceOrientation:UIInterfaceOrientationPortrait];
  [result addPointerEventPath:path];
  return result;
}

// Check the whole sequence before passing any points to Recap. Separate
// down ticks can share the same set of active fingers.
static BOOL FBValidTouchSteps(NSArray<FBTouchStep *> *steps)
{
  NSUInteger active = 0;
  NSTimeInterval lastOffset = 0;
  for (FBTouchStep *step in steps) {
    NSUInteger count = step.points.count;
    if (!count || !isfinite(step.offset) || step.offset < lastOffset
        || (step.lift ? count > active : count > FBMaxStreamFingers - active)) {
      return NO;
    }
    active = step.lift ? active - count : active + count;
    lastOffset = step.offset;
  }
  return steps.count > 0 && active == 0;
}

@interface FBW3CTouchStream ()
@property (nonatomic) XCUIScreen *screen;
@property (nonatomic) id proxy;
@end

@implementation FBW3CTouchStream

+ (nullable instancetype)streamForContext:(FBGestureCoordinateContext *)context
{
  // The stream uses the main display's point dimensions. An iPad can
  // enumerate additional screens even with the app on its main screen.
  // Single-display commands already checked the display at validation.
  if (!FBTouchStreamClass() || (context.usesWindowCoordinates
      && context.screen.displayID != XCUIScreen.mainScreen.displayID)) {
    return nil;
  }
  id proxy = FBXCTestDaemonsProxy.eventSynthesisProxy;
  if (!proxy) {
    return nil;
  }
  FBW3CTouchStream *player = [self new];
  player.screen = context.screen;
  player.proxy = proxy;
  return player;
}

- (nullable XCSynthesizedEventRecord *)recordForSteps:(NSArray<FBTouchStep *> *)steps
{
  Class cls = FBTouchStreamClass();
  if (!FBValidTouchSteps(steps) || ![cls instancesRespondToSelector:@selector(touchDownAtPoints:touchCount:)]
      || ![cls instancesRespondToSelector:@selector(liftUpAtPoints:touchCount:)]) {
    return nil;
  }
  return FBTouchStreamRecord(self.screen, ^(id<FBTouchStream> composer, CGAffineTransform transform) {
    NSTimeInterval previous = 0;
    FBTouchStep *last = nil;
    NSUInteger active = 0;
    for (FBTouchStep *step in steps) {
      NSUInteger count = step.points.count;
      CGPoint points[FBMaxStreamFingers];
      for (NSUInteger i = 0; i < count; i++) {
        points[i] = CGPointApplyAffineTransform(step.points[i].CGPointValue, transform);
      }
      NSTimeInterval delay = step.offset - previous;
      // A long silent interval can end a press early. Sample the same
      // positions just before lift, only for a fully synchronized hold.
      if (step.lift && !last.lift && active == count && delay > 0.25
          && [last.points isEqualToArray:step.points]
          && [composer respondsToSelector:@selector(moveToPoints:touchCount:duration:)]) {
        const NSTimeInterval sampleBeforeLift = 0.03;
        [composer advanceTime:delay - sampleBeforeLift];
        [composer moveToPoints:points touchCount:count duration:0];
        delay = sampleBeforeLift;
      }
      [composer advanceTime:delay];
      if (step.lift) {
        [composer liftUpAtPoints:points touchCount:count];
        active -= count;
      } else {
        [composer touchDownAtPoints:points touchCount:count];
        active += count;
      }
      previous = step.offset;
      last = step;
    }
  });
}

- (BOOL)dispatchRecord:(XCSynthesizedEventRecord *)stream error:(NSError **)error
{
  // The high-level synthesizer rejects a target frame. Send the
  // stream to XCTest directly and never replay on a dispatch error.
  return [FBXCTestDaemonsProxy synthesizeEventWithRecord:stream proxy:self.proxy confirmationInterval:1 error:error];
}

@end

#endif

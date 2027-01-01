#import "FBW3CPen.h"

#if !TARGET_OS_TV && !TARGET_OS_WATCH

#import "FBMacros.h"
#import "FBW3CActionsHelpers.h"
#import "FBW3CDigitizer.h"
#import "FBW3CPointerItems.h"

// Bound the expanded recording even when a client supplies a very large duration.
static const NSUInteger FBMaxPenSamples = 4096;
static const double FBPenSamplesPerSecond = 60;

static CFTypeRef FBSingleContact(const FBW3CDigitizer *hid, CFTypeRef event, CFIndex type, BOOL touching)
{
  CFArrayRef points = hid->children(event);
  if (!points || CFArrayGetCount(points) != 1) {
    return NULL;
  }
  CFTypeRef contact = CFArrayGetValueAtIndex(points, 0);
  if (!contact || hid->eventType(contact) != FBDigitizer || hid->integer(contact, FBDigitizerType) != type
      || hid->integer(contact, FBDigitizerTouch) != touching) {
    return NULL;
  }
  return contact;
}

@interface FBW3CPenSample ()
@property (nonatomic, readonly) double altitude;
@property (nonatomic, readonly) double azimuth;
@property (nonatomic, readonly) double twist;
@property (nonatomic, readonly) double pressure;
@end

@implementation FBW3CPenSample

// https://www.w3.org/TR/pointerevents3/#converting-between-tiltx-tilty-and-altitudeangle-azimuthangle
- (void)setTiltX:(NSInteger)x tiltY:(NSInteger)y
{
  if (labs(x) == 90 || labs(y) == 90) {
    _altitude = 0;
    if (x == 0) {
      _azimuth = y > 0 ? M_PI_2 : 3 * M_PI_2;
    } else {
      _azimuth = y == 0 && x < 0 ? M_PI : 0;
    }
    return;
  }
  double tx = tan((double)x * M_PI / 180);
  double ty = tan((double)y * M_PI / 180);
  _altitude = atan2(1, hypot(tx, ty));
  _azimuth = atan2(ty, tx);
  if (_azimuth < 0) {
    _azimuth += 2 * M_PI;
  }
}

- (instancetype)initWithPhase:(FBPenPhase)phase point:(CGPoint)point offset:(NSTimeInterval)offset
                   attributes:(NSDictionary *)attributes previous:(nullable FBW3CPenSample *)previous
{
  self = [super init];
  if (self) {
    _phase = phase;
    _point = point;
    _offset = offset;
    _altitude = previous ? previous.altitude : M_PI_2;
    _azimuth = previous.azimuth;
    if (attributes[@"tiltX"] || attributes[@"tiltY"]) {
      [self setTiltX:[attributes[@"tiltX"] integerValue] tiltY:[attributes[@"tiltY"] integerValue]];
    }
    if (attributes[@"altitudeAngle"]) {
      _altitude = [attributes[@"altitudeAngle"] doubleValue];
    }
    if (attributes[@"azimuthAngle"]) {
      _azimuth = [attributes[@"azimuthAngle"] doubleValue];
    }
    _twist = attributes[@"twist"] ? [attributes[@"twist"] doubleValue] * M_PI / 180 : previous.twist;
    id pressure = attributes[@"pressure"];
    _pressure = [pressure isKindOfClass:NSNumber.class] ? [pressure doubleValue] : previous.pressure;
  }
  return self;
}

// Each move contributes one Recap event per sample, even for instant moves.
// The stream needs a one-to-one match between events and pen attributes.
+ (BOOL)appendItem:(FBW3CGestureItem *)item
             phase:(FBPenPhase)phase
                to:(NSMutableArray<FBW3CPenSample *> *)samples
             error:(NSError **)error
{
  FBW3CPenSample *previous = phase == FBPenDown ? nil : samples.lastObject;
  CGPoint target = phase == FBPenUp ? previous.point : item.screenPoint;
  if (!isfinite(target.x) || !isfinite(target.y)) {
    FBInvalidActionArgument(@"Cannot resolve the on-screen position of the pen", error);
    return NO;
  }

  // Multiply whole milliseconds first. Converting 4150 ms to seconds before
  // multiplying by 60 gives 249.00000000000003 and rounds up an extra sample.
  double duration = phase == FBPenMove ? item.duration : 0;
  double required = MAX(1, ceil(duration * FBPenSamplesPerSecond / 1000.0));
  if (required > (double)(FBMaxPenSamples - samples.count)) {
    FBInvalidActionArgument([NSString stringWithFormat:@"Pen actions exceed the limit of %@ contact samples",
                             @(FBMaxPenSamples)], error);
    return NO;
  }
  NSUInteger count = (NSUInteger)required;
  for (NSUInteger i = 1; i <= count; i++) {
    double fraction = (double)i / (double)count;
    CGPoint point = target;
    if (i < count) {
      point.x = (1 - fraction) * previous.point.x + fraction * target.x;
      point.y = (1 - fraction) * previous.point.y + fraction * target.y;
    }
    NSTimeInterval offset = FBMillisToSeconds(item.offset + duration * fraction);
    [samples addObject:[[self alloc] initWithPhase:phase point:point offset:offset
                                       attributes:item.actionItem previous:previous]];
  }
  return YES;
}

+ (nullable NSArray<FBW3CPenSample *> *)samplesForItems:(NSArray<FBW3CGestureItem *> *)items error:(NSError **)error
{
  NSMutableArray<FBW3CPenSample *> *samples = [NSMutableArray array];
  BOOL pressed = NO;
  BOOL hasMove = NO;
  for (FBW3CGestureItem *item in items) {
    if ([item isKindOfClass:FBPointerPauseItem.class]) {
      continue;
    }
    FBPenPhase phase;
    if ([item isKindOfClass:FBPointerMoveItem.class]) {
      hasMove = YES;
      if (!pressed) {
        // In-air moves position the next stroke without sending a hover.
        continue;
      }
      phase = FBPenMove;
    } else {
      if ([item.actionItem[@"button"] integerValue] != 0) {
        FBUnsupportedAction(@"Only the pen tip (button 0) is supported", error);
        return nil;
      }
      BOOL down = [item isKindOfClass:FBPointerDownItem.class];
      if (down == pressed) {
        continue; // Repeated down or already released.
      }
      pressed = down;
      phase = down ? FBPenDown : FBPenUp;
    }
    if (![self appendItem:item phase:phase to:samples error:error]) {
      return nil;
    }
  }
  if (pressed) {
    FBUnsupportedAction(@"Release the pen within the same actions request", error);
    return nil;
  }
  if (hasMove && !samples.count) {
    FBUnsupportedAction(@"Pen hover is not supported", error);
    return nil;
  }
  return samples;
}

// UIKit reports azimuth in the view's axes. Recap records a portrait screen
// and HID measures the angle in the opposite direction.
static double FBStylusAzimuth(double angle, UIInterfaceOrientation orientation)
{
  switch (orientation) {
    case UIInterfaceOrientationLandscapeLeft:
      angle -= M_PI_2;
      break;
    case UIInterfaceOrientationLandscapeRight:
      angle += M_PI_2;
      break;
    case UIInterfaceOrientationPortraitUpsideDown:
      angle += M_PI;
      break;
    case UIInterfaceOrientationUnknown:
    case UIInterfaceOrientationPortrait:
    default:
      break;
  }
  return fmod(4 * M_PI - angle, 2 * M_PI);
}

// Replace only the finger child. Recap owns the parent, timing and normalized position.
- (BOOL)applyToDigitizerEvent:(CFTypeRef)event orientation:(UIInterfaceOrientation)orientation
{
  const FBW3CDigitizer *hid = FBW3CDigitizerFunctions();
  if (!hid || !hid->scalar || !hid->timestamp || !hid->removeEvent || !hid->appendEvent
      || !hid->createStylus || !event || hid->eventType(event) != FBDigitizer) {
    return NO;
  }
  BOOL touching = self.phase != FBPenUp;
  CFTypeRef finger = FBSingleContact(hid, event, FBFinger, touching);
  if (!finger) {
    return NO;
  }

  // WebKit scales normalized pressure to 500. UIKit may still report zero force.
  // HID measures altitude from the normal.
  double force = touching ? self.pressure * 500 : 0;
  CFTypeRef pen = hid->createStylus(NULL, hid->timestamp(finger),
                                    (uint32_t)hid->integer(finger, FBDigitizerIndex),
                                    (uint32_t)hid->integer(finger, FBDigitizerIdentity),
                                    (uint32_t)hid->integer(finger, FBDigitizerMask), 0,
                                    hid->scalar(finger, FBDigitizerX), hid->scalar(finger, FBDigitizerY), 0,
                                    force, force, self.twist, M_PI_2 - self.altitude,
                                    FBStylusAzimuth(self.azimuth, orientation),
                                    hid->integer(finger, FBDigitizerRange) != 0, touching,
                                    touching ? FBTransducerTouch : 0);
  if (!pen) {
    return NO;
  }
  hid->removeEvent(event, finger, 0);
  hid->appendEvent(event, pen, 0);
  BOOL valid = FBSingleContact(hid, event, FBStylus, touching) == pen;
  CFRelease(pen);
  return valid;
}

@end

#endif

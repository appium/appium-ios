#import "FBInputEventsViewController.h"
#import <UIKit/UIGestureRecognizerSubclass.h>

// Observe the entire subtree without taking touches away from controls or scrolling.
@interface FBTouchRecorder : UIGestureRecognizer
@property (nonatomic) NSMutableArray<UITouch *> *active;
@property (nonatomic) NSMutableArray<NSDictionary *> *events;
@property (nonatomic) NSMutableArray<NSNumber *> *pointerIds;
@property (nonatomic) NSUInteger count;
@property (nonatomic) long long downTime;
@property (nonatomic) long long duration;
@end

@implementation FBTouchRecorder

- (instancetype)init
{
  self = [super initWithTarget:nil action:NULL];
  if (self) {
    _active = [NSMutableArray array];
    _pointerIds = [NSMutableArray array];
    _events = [NSMutableArray array];
    self.cancelsTouchesInView = NO;
    self.delaysTouchesEnded = NO;
  }
  return self;
}

- (BOOL)canBePreventedByGestureRecognizer:(UIGestureRecognizer *)other
{
  return NO;
}

- (void)clear
{
  [self.active removeAllObjects];
  [self.pointerIds removeAllObjects];
  [self.events removeAllObjects];
  self.count = 0;
  self.duration = 0;
}

- (void)record:(NSString *)action index:(NSUInteger)index event:(UIEvent *)event
{
  NSMutableArray *pointers = [NSMutableArray array];
  for (NSUInteger i = 0; i < self.active.count; i++) {
    UITouch *touch = self.active[i];
    CGPoint point = [touch locationInView:nil];
    NSMutableDictionary *pointer = [@{
      @"id": self.pointerIds[i], @"x": @(point.x), @"y": @(point.y),
      @"toolType": @(touch.type), @"pressure": @(touch.force), @"size": @(touch.majorRadius),
    } mutableCopy];
    if (touch.type == UITouchTypePencil) {
      pointer[@"altitude"] = @(touch.altitudeAngle);
      pointer[@"azimuth"] = @([touch azimuthAngleInView:nil]);
      if (@available(iOS 17.5, *)) {
        pointer[@"roll"] = @(touch.rollAngle);
      }
    }
    [pointers addObject:pointer];
  }
  long long time = llround(event.timestamp * 1000);
  if ([action isEqualToString:@"ACTION_DOWN"]) {
    self.downTime = time;
  } else if ([action isEqualToString:@"ACTION_UP"] || [action isEqualToString:@"ACTION_CANCEL"]) {
    self.duration = time - self.downTime;
  }
  if (self.events.count == 128) {
    [self.events removeObjectAtIndex:0];
  }
  self.count++;
  [self.events addObject:@{
    @"action": action, @"actionIndex": @(index), @"downTime": @(self.downTime),
    @"eventTime": @(time), @"source": @(event.type), @"buttonState": @(event.buttonMask),
    @"pointers": pointers,
  }];
}

- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event
{
  for (UITouch *touch in touches) {
    NSUInteger index = self.active.count;
    NSUInteger pointerId = 0;
    while ([self.pointerIds containsObject:@(pointerId)]) {
      pointerId++;
    }
    [self.pointerIds addObject:@(pointerId)];
    [self.active addObject:touch];
    [self record:index ? @"ACTION_POINTER_DOWN" : @"ACTION_DOWN" index:index event:event];
  }
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event
{
  if (self.active.count) {
    [self record:@"ACTION_MOVE" index:0 event:event];
  }
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event
{
  for (UITouch *touch in touches) {
    NSUInteger index = [self.active indexOfObjectIdenticalTo:touch];
    if (index != NSNotFound) {
      [self record:self.active.count == 1 ? @"ACTION_UP" : @"ACTION_POINTER_UP" index:index event:event];
      [self.active removeObjectAtIndex:index];
      [self.pointerIds removeObjectAtIndex:index];
    }
  }
  if (!self.active.count) {
    self.state = UIGestureRecognizerStateFailed;
  }
}

- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event
{
  if (self.active.count) {
    [self record:@"ACTION_CANCEL" index:0 event:event];
    [self.active removeAllObjects];
    [self.pointerIds removeAllObjects];
  }
  self.state = UIGestureRecognizerStateFailed;
}

@end

// Let the pad receive vertical drags even when the controls overflow.
@interface FBInputScrollView : UIScrollView
@property (nonatomic, weak) UIView *pad;
@end

@implementation FBInputScrollView
- (BOOL)gestureRecognizerShouldBegin:(UIGestureRecognizer *)recognizer
{
  if (recognizer == self.panGestureRecognizer && self.pad
      && CGRectContainsPoint(self.pad.bounds, [recognizer locationInView:self.pad])) {
    return NO;
  }
  return [super gestureRecognizerShouldBegin:recognizer];
}

- (BOOL)touchesShouldCancelInContentView:(UIView *)view
{
  return view != self.pad;
}
@end

@implementation FBInputEventsViewController {
  BOOL _timing;
  FBTouchRecorder *_recorder;
  UITapGestureRecognizer *_doubleTap;
  FBInputScrollView *_controls;
  FBInputScrollView *_viewport;
  UIButton *_check;
  UIButton *_pad;
  NSLayoutConstraint *_targetLeft;
  NSLayoutConstraint *_targetRight;
  UIButton *_scroll;
  UIButton *_busy;
  NSTimer *_clock;
  __weak UIGestureRecognizer *_disabledContentPop;
  UILabel *_summary;
  UILabel *_history;
  NSUInteger _delay;
  NSUInteger _revision;
  NSUInteger _mouseHovers;
  NSMutableArray<NSDictionary *> *_mouseHoverPoints;
  NSUInteger _clicks;
  NSUInteger _longClicks;
  NSUInteger _doubleTaps;
  NSString *_lastClicked;
}

- (instancetype)initWithTiming:(BOOL)timing
{
  self = [super initWithNibName:nil bundle:nil];
  if (self) {
    _timing = timing;
  }
  return self;
}

- (UIButton *)button:(NSString *)name title:(NSString *)title action:(SEL)action
{
  UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
  button.accessibilityIdentifier = name;
  [button setTitle:title forState:UIControlStateNormal];
  button.backgroundColor = UIColor.secondarySystemBackgroundColor;
  button.layer.cornerRadius = 8;
  [button.heightAnchor constraintGreaterThanOrEqualToConstant:44].active = YES;
  [button addTarget:self action:action forControlEvents:UIControlEventTouchUpInside];
  return button;
}

- (UIStackView *)row:(NSArray<UIView *> *)views
{
  UIStackView *row = [[UIStackView alloc] initWithArrangedSubviews:views];
  row.distribution = UIStackViewDistributionFillEqually;
  row.spacing = 8;
  return row;
}

- (FBInputScrollView *)wrap:(UIView *)content identifier:(NSString *)identifier
{
  FBInputScrollView *scroll = [FBInputScrollView new];
  scroll.accessibilityIdentifier = identifier;
  scroll.delaysContentTouches = NO;
  [scroll addSubview:content];
  content.translatesAutoresizingMaskIntoConstraints = NO;
  UILayoutGuide *guide = scroll.contentLayoutGuide;
  [NSLayoutConstraint activateConstraints:@[
    [content.topAnchor constraintEqualToAnchor:guide.topAnchor],
    [content.bottomAnchor constraintEqualToAnchor:guide.bottomAnchor],
    [content.leadingAnchor constraintEqualToAnchor:guide.leadingAnchor],
    [content.trailingAnchor constraintEqualToAnchor:guide.trailingAnchor],
    [content.widthAnchor constraintEqualToAnchor:scroll.frameLayoutGuide.widthAnchor],
  ]];
  return scroll;
}

- (void)viewDidLoad
{
  [super viewDidLoad];
  self.title = _timing ? @"Gesture Timing" : @"Touch Event Recorder";
  self.view.backgroundColor = UIColor.systemBackgroundColor;
  _check = [self button:@"input_check" title:@"Check" action:@selector(clicked:)];
  UIButton *hold = [self button:@"input_hold" title:@"Press and hold" action:@selector(clicked:)];
  [hold addGestureRecognizer:[[UILongPressGestureRecognizer alloc] initWithTarget:self action:@selector(held:)]];
  _pad = [self button:@"input_pad" title:@"Multi-touch area" action:@selector(clicked:)];
  _mouseHoverPoints = [NSMutableArray array];
  UIHoverGestureRecognizer *hover = [[UIHoverGestureRecognizer alloc] initWithTarget:self action:@selector(mouseHovered:)];
  hover.allowedTouchTypes = @[@(UITouchTypeIndirectPointer)];
  [_pad addGestureRecognizer:hover];
  _pad.multipleTouchEnabled = YES;
  [_pad.heightAnchor constraintGreaterThanOrEqualToConstant:140].active = YES;
  [_pad setContentHuggingPriority:UILayoutPriorityDefaultLow - 1 forAxis:UILayoutConstraintAxisVertical];

  UIStackView *area = [[UIStackView alloc] initWithArrangedSubviews:@[[self row:@[_check, hold]], _pad]];
  area.axis = UILayoutConstraintAxisVertical;
  area.spacing = 8;
  area.accessibilityIdentifier = @"input_area";
  if (_timing) {
    [self addTimingControls:area];
  }
  _recorder = [FBTouchRecorder new];
  [area addGestureRecognizer:_recorder];
  _doubleTap = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(doubleTapped)];
  _doubleTap.numberOfTapsRequired = 2;
  _doubleTap.cancelsTouchesInView = NO;
  _doubleTap.delaysTouchesEnded = NO;
  [area addGestureRecognizer:_doubleTap];
  _controls = [self wrap:area identifier:@"input_controls"];
  _controls.pad = _pad;
  [area.heightAnchor constraintGreaterThanOrEqualToAnchor:_controls.frameLayoutGuide.heightAnchor].active = YES;

  UIButton *read = [self button:@"input_read" title:@"Read" action:@selector(read)];
  UIButton *reset = [self button:@"input_reset" title:@"Reset" action:@selector(reset)];
  _summary = [UILabel new];
  _summary.accessibilityIdentifier = @"input_summary";
  _summary.font = [UIFont monospacedDigitSystemFontOfSize:13 weight:UIFontWeightMedium];
  _summary.numberOfLines = 2;
  _history = [UILabel new];
  _history.accessibilityIdentifier = @"event_history";
  _history.font = [UIFont monospacedSystemFontOfSize:11 weight:UIFontWeightRegular];
  _history.textColor = UIColor.secondaryLabelColor;
  UIStackView *stack = [[UIStackView alloc] initWithArrangedSubviews:@[
    _controls, [self row:@[read, reset]], _summary, _history
  ]];
  stack.axis = UILayoutConstraintAxisVertical;
  stack.spacing = 8;
  stack.translatesAutoresizingMaskIntoConstraints = NO;
  [self.view addSubview:stack];
  UILayoutGuide *safe = self.view.safeAreaLayoutGuide;
  [NSLayoutConstraint activateConstraints:@[
    [stack.leadingAnchor constraintEqualToAnchor:safe.leadingAnchor constant:12],
    [stack.trailingAnchor constraintEqualToAnchor:safe.trailingAnchor constant:-12],
    [stack.topAnchor constraintEqualToAnchor:safe.topAnchor constant:8],
    [stack.bottomAnchor constraintEqualToAnchor:safe.bottomAnchor constant:-8],
  ]];
  [self read];
}

- (void)addTimingControls:(UIStackView *)area
{
  UIButton *shift = [self button:@"input_shift" title:@"Move target" action:@selector(shift:)];
  _busy = [self button:@"input_busy" title:@"Live clock" action:@selector(toggleClock)];
  [area addArrangedSubview:[self row:@[shift, _busy]]];
  [area addArrangedSubview:[self button:@"input_load" title:@"Check handler: 0 ms" action:@selector(changeDelay:)]];
  UIView *track = [UIView new];
  UIButton *target = [self button:@"input_target" title:@"Target" action:@selector(clicked:)];
  target.translatesAutoresizingMaskIntoConstraints = NO;
  [track addSubview:target];
  _targetLeft = [target.leftAnchor constraintEqualToAnchor:track.leftAnchor];
  _targetRight = [target.rightAnchor constraintEqualToAnchor:track.rightAnchor];
  [NSLayoutConstraint activateConstraints:@[
    _targetLeft, [target.widthAnchor constraintEqualToConstant:120],
    [target.topAnchor constraintEqualToAnchor:track.topAnchor],
    [target.bottomAnchor constraintEqualToAnchor:track.bottomAnchor],
  ]];
  [area addArrangedSubview:track];
  _scroll = [self button:@"input_scroll" title:@"Scroll to check" action:@selector(clicked:)];
  [_scroll.heightAnchor constraintEqualToConstant:88].active = YES;
  _viewport = [self wrap:_scroll identifier:@"input_viewport"];
  [_viewport.heightAnchor constraintEqualToConstant:52].active = YES;
  [area addArrangedSubview:_viewport];
}

- (void)shift:(UIButton *)sender
{
  BOOL moveRight = _targetLeft.active;
  [NSLayoutConstraint deactivateConstraints:@[_targetLeft, _targetRight]];
  _targetRight.active = moveRight;
  _targetLeft.active = !moveRight;
  [self clicked:sender];
}

- (void)changeDelay:(UIButton *)sender
{
  _delay = _delay == 0 ? 120 : (_delay == 120 ? 350 : 0);
  [sender setTitle:[NSString stringWithFormat:@"Check handler: %lu ms", (unsigned long)_delay]
          forState:UIControlStateNormal];
}

- (void)toggleClock
{
  _busy.selected = !_busy.selected;
  [self updateClock];
}

- (void)updateClock
{
  [_clock invalidate];
  if (!_busy.selected) {
    [_pad setTitle:@"Multi-touch area" forState:UIControlStateNormal];
    return;
  }
  __weak UIButton *pad = _pad;
  _clock = [NSTimer timerWithTimeInterval:0.1 repeats:YES block:^(NSTimer *timer) {
    NSString *time = [NSString stringWithFormat:@"%.0f", NSProcessInfo.processInfo.systemUptime * 1000];
    [UIView performWithoutAnimation:^{
      [pad setTitle:time forState:UIControlStateNormal];
    }];
  }];
  [NSRunLoop.mainRunLoop addTimer:_clock forMode:NSRunLoopCommonModes];
}

- (void)viewWillAppear:(BOOL)animated
{
  [super viewWillAppear:animated];
#if !TARGET_OS_TV && __IPHONE_OS_VERSION_MAX_ALLOWED >= 260000
  if (@available(iOS 26.0, *)) {
    // Keep rightward drags on the pad from navigating back.
    UIGestureRecognizer *pop = self.navigationController.interactiveContentPopGestureRecognizer;
    if (pop.enabled) {
      _disabledContentPop = pop;
      pop.enabled = NO;
    }
  }
#endif
  [self updateClock];
}

- (void)viewWillDisappear:(BOOL)animated
{
  [super viewWillDisappear:animated];
  _disabledContentPop.enabled = YES;
  _disabledContentPop = nil;
  [_clock invalidate];
}

- (void)clicked:(UIButton *)sender
{
  _clicks++;
  _lastClicked = sender.accessibilityIdentifier;
  if (sender == _check || sender == _scroll) {
    sender.selected = !sender.selected;
  }
  if (sender == _check && _delay) {
    [NSThread sleepForTimeInterval:_delay / 1000.0];
  }
}

- (void)held:(UILongPressGestureRecognizer *)gesture
{
  if (gesture.state == UIGestureRecognizerStateBegan) {
    _longClicks++;
  }
}

- (void)doubleTapped
{
  _doubleTaps++;
}

- (void)mouseHovered:(UIHoverGestureRecognizer *)recognizer
{
  if (recognizer.state == UIGestureRecognizerStateBegan || recognizer.state == UIGestureRecognizerStateChanged) {
    _mouseHovers++;
    CGPoint point = [recognizer locationInView:nil];
    // Keep a bounded history separate from the touch and button events.
    if (_mouseHoverPoints.count == 64) {
      [_mouseHoverPoints removeObjectAtIndex:0];
    }
    [_mouseHoverPoints addObject:@{@"x": @(point.x), @"y": @(point.y)}];
  }
}

- (void)reset
{
  _mouseHovers = 0;
  [_mouseHoverPoints removeAllObjects];
  [_recorder clear];
  _doubleTap.enabled = NO;
  _doubleTap.enabled = YES;
  _clicks = _longClicks = _doubleTaps = 0;
  _lastClicked = nil;
  _check.selected = _scroll.selected = NO;
  _controls.contentOffset = _viewport.contentOffset = CGPointZero;
  _targetRight.active = NO;
  _targetLeft.active = YES;
  [self read];
}

- (void)read
{
  // Drop whole events from the front to keep the accessibility label valid JSON.
  NSMutableArray *events = [NSMutableArray array];
  NSUInteger remaining = 98000;
  for (NSDictionary *event in _recorder.events.reverseObjectEnumerator) {
    NSUInteger length = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil].length + 1;
    if (length > remaining) {
      break;
    }
    remaining -= length;
    [events insertObject:event atIndex:0];
  }
  NSDictionary *report = @{
    @"revision": @(++_revision), @"eventCount": @(_recorder.count), @"events": events,
    @"activePointers": @(_recorder.active.count), @"lastDurationMs": @(_recorder.duration),
    @"doubleTaps": @(_doubleTaps), @"clicks": @(_clicks), @"longClicks": @(_longClicks),
    @"mouseHoverPoints": _mouseHoverPoints, @"mouseHovers": @(_mouseHovers),
    @"lastClicked": _lastClicked ?: @"",
  };
  _summary.text = [NSString stringWithFormat:@"Events %@ · Clicks %@ · Long %@\nDouble %@ · Last %@ ms",
                   report[@"eventCount"], report[@"clicks"], report[@"longClicks"],
                   report[@"doubleTaps"], report[@"lastDurationMs"]];
  NSData *data = [NSJSONSerialization dataWithJSONObject:report options:0 error:nil];
  _history.text = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}
@end

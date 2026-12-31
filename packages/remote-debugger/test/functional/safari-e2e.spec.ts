import assert from 'node:assert/strict';
import {describe, it, type TestContext} from 'node:test';

import {errors} from '@appium/base-driver';
import type {StringRecord} from '@appium/types';
import {retryInterval} from 'asyncbox';

import {PAGE_TITLE, useRemoteDebuggerFixture} from './rd-fixture.js';

describe('Safari remote debugger', function () {
  const fixture = useRemoteDebuggerFixture();

  it('should be able to connect and get app', async function () {
    await retryInterval(10, 500, async () => {
      const pageArray = await fixture.rd().selectApp(fixture.address());
      assert.ok(pageArray.filter((page) => page.title === PAGE_TITLE).length >= 1);
    });
  });

  it('should be able to monitor network events', async function (ctx: TestContext) {
    if (process.env.CI) {
      // TODO: this test is flaky on CI due to its slowness
      return ctx.skip();
    }

    const networkEvents: {event: StringRecord; method: string}[] = [];
    fixture.rd().startNetwork((_err?: Error, event?: StringRecord, method?: string) => {
      if (event && method) {
        networkEvents.push({event, method});
      }
    });

    await fixture.selectTestPage();

    await fixture.rd().navToUrl(`https://github.com`);

    await fixture.rd().navToUrl(`${fixture.address()}/frameset.html`);

    await retryInterval(50, 100, async function () {
      assert.ok(networkEvents.length >= 1);
      assert.ok(networkEvents.find(({event}) => event?.request?.url === 'https://github.com/') != null);
    });
  });

  describe('capture', function () {
    it('full viewport', async function () {
      await fixture.selectTestPage();

      const screenshot = await fixture.rd().captureScreenshot();
      assert.ok(screenshot.startsWith('iVBOR'));
    });

    it('rect on a viewport', async function () {
      await fixture.selectTestPage();

      const screenshot = await fixture.rd().captureScreenshot({
        rect: {x: 0, y: 0, width: 100, height: 100},
      });
      assert.ok(screenshot.startsWith('iVBOR'));
    });

    it('full page', async function () {
      await fixture.selectTestPage();

      const screenshot = await fixture.rd().captureScreenshot({
        coordinateSystem: 'Page',
      });
      assert.ok(screenshot.startsWith('iVBOR'));
    });

    it('whole document', async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      const viewport = await rd.execute<{width: number; height: number; dpr: number}>(
        `document.body.insertAdjacentHTML('beforeend', '<div style="height: 3000px"></div>');
        window.scrollTo(0, 500);
        ({width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio})`,
      );

      const png = Buffer.from(await rd.captureScreenshot({fullPage: true}), 'base64');
      // the IHDR chunk holds the image size
      assert.strictEqual(png.readUInt32BE(16), viewport.width * viewport.dpr);
      assert.ok(png.readUInt32BE(20) > Math.max(viewport.height, 3000) * viewport.dpr);
      assert.deepStrictEqual(await rd.execute('({y: window.scrollY})'), {y: 500});
      // the size alone does not show whether the right area has been captured
      const expected = await rd.captureScreenshot({
        rect: {x: 0, y: 0, width: png.readUInt32BE(16) / viewport.dpr, height: png.readUInt32BE(20) / viewport.dpr},
        coordinateSystem: 'Page',
      });
      assert.ok(png.toString('base64') === expected, 'the image differs from the document');
    });

    it('whole RTL document', async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      const {x, width, height} = await rd.execute<{x: number; width: number; height: number}>(
        `document.documentElement.dir = 'rtl';
        document.body.insertAdjacentHTML('beforeend', '<div style="width: 1500px; height: 50px; background: red"></div>');
        const root = document.scrollingElement;
        ({x: root.clientWidth - root.scrollWidth, width: root.scrollWidth, height: root.scrollHeight})`,
      );
      assert.ok(x < 0);

      const screenshot = await rd.captureScreenshot({fullPage: true});
      const expected = await rd.captureScreenshot({rect: {x, y: 0, width, height}, coordinateSystem: 'Page'});
      assert.ok(screenshot === expected, 'the image differs from the document');
    });

    it('whole LTR document with an RTL body', async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      // the marker sits at the right edge of the document
      const {width, height} = await rd.execute<{width: number; height: number}>(
        `document.documentElement.dir = 'ltr';
        document.body.dir = 'rtl';
        document.body.insertAdjacentHTML('beforeend',
          '<div style="position: absolute; left: 1450px; top: 0; width: 50px; height: 50px; background: red"></div>');
        const root = document.scrollingElement;
        ({width: root.scrollWidth, height: root.scrollHeight})`,
      );
      assert.strictEqual(width, 1500);

      const screenshot = await rd.captureScreenshot({fullPage: true});
      const expected = await rd.captureScreenshot({rect: {x: 0, y: 0, width, height}, coordinateSystem: 'Page'});
      assert.ok(screenshot === expected, 'the image differs from the document');
    });

    it('larger than a single Web Inspector frame', async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      // noise does not compress, so this exceeds the default 20 MB frame limit
      await rd.execute(
        `const canvas = document.createElement('canvas');
        // the size in device pixels does not depend on the pixel ratio
        canvas.width = 1206;
        canvas.height = 4500;
        canvas.style.cssText =
          'display: block; width: ' + 1206 / devicePixelRatio + 'px; height: ' + 4500 / devicePixelRatio + 'px';
        const context = canvas.getContext('2d');
        const image = context.createImageData(canvas.width, canvas.height);
        for (let i = 0; i < image.data.length; i++) {
          image.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
        }
        context.putImageData(image, 0, 0);
        document.body.replaceChildren(canvas);
        ({})`,
      );

      const screenshot = await fixture.rd().captureScreenshot({fullPage: true});
      assert.ok(screenshot.length > 20 * 1024 * 1024);
    });

    it('rect on a page', async function () {
      await fixture.selectTestPage();

      const screenshot = await fixture.rd().captureScreenshot({
        rect: {x: 0, y: 0, width: 100, height: 100},
        coordinateSystem: 'Page',
      });
      assert.ok(screenshot.startsWith('iVBOR'));
    });
  });

  it('should drive a full WebDriver-style round trip over an Automation session without disrupting normal traffic', async function () {
    await fixture.selectTestPage();

    const rd = fixture.rd();
    try {
      const session = await rd.startAutomationSession();
      assert.strictEqual(session.isStarted, true);
      assert.ok(session.currentWindowHandle);

      await session.navigate(`${fixture.address()}/`);
      assert.strictEqual(await session.getTitle(), PAGE_TITLE);

      const div = await session.findElement('css selector', '#somediv');
      assert.ok(div);
      assert.strictEqual(await session.getText(div), 'This is in #somediv');
      assert.strictEqual(await session.isDisplayed(div), true);

      const hiddenDiv = await session.findElement('css selector', '#hiddendiv');
      assert.ok(hiddenDiv);
      assert.strictEqual(await session.isDisplayed(hiddenDiv), false);

      const input = await session.findElement('css selector', '#input');
      assert.ok(input);
      // Exercises the click/sendKeys wire protocol round-trip (params build correctly,
      // the calls don't error). NOT asserting on the typed value landing in #input's
      // value: confirmed against a real Simulator that even a correct touch-down/up
      // sequence (per WebKit's own Automation.json) doesn't reliably move real UI-level
      // input focus there, independently of this library's code - script-level DOM state
      // (activeElement, .focus()) is unaffected and still verified below.
      await session.click(input);
      await session.sendKeys(input, 'hello automation');
      const focused = await session.getActiveElement();
      assert.ok(focused);
      assert.deepStrictEqual(focused, input);

      // W3C Actions API translation round-trip: a raw touch tap via Element-relative
      // origin (exercises sourceType mapping, origin/nodeHandle resolution, and the
      // down->up tick-state translation against real WebKit, not just unit-tested logic).
      await session.performW3CActions([
        {
          type: 'pointer',
          id: 'finger1',
          parameters: {pointerType: 'touch'},
          actions: [
            {type: 'pointerMove', x: 0, y: 0, origin: div as any, duration: 0},
            {type: 'pointerDown', button: 0},
            {type: 'pointerUp', button: 0},
          ],
        },
      ]);

      // W3C error mapping round-trip against real WebKit: a bogus node handle triggers
      // WebKit's own native-protocol "InvalidNodeIdentifier" error...
      await assert.rejects(
        session.getText({ELEMENT: 'does-not-exist', 'element-6066-11e4-a52e-4f735466cecf': 'does-not-exist'}),
        errors.StaleElementReferenceError,
      );
      // ...and an atom throwing a BotError (clear() on a non-editable div) surfaces as the
      // matching W3C error too, recovered from the state our atoms embed under WebKit's
      // generic JavaScriptError classification (see lib/rpc/automation/errors.ts).
      await assert.rejects(session.clear(div), errors.InvalidElementStateError);

      assert.ok(Array.isArray(await session.getCookies()));

      const screenshot = await session.screenshot();
      assert.ok(screenshot.startsWith('iVBOR'));
    } finally {
      // Must always run, or a leaked session breaks every test after this one.
      await rd.stopAutomationSession();
    }
    assert.strictEqual(rd.automationSession, undefined);
  });

  it(`should be able to call 'selectApp' after already connecting to app`, async function () {
    // this mimics the situation of getting all contexts multiple times
    await fixture.selectTestPage();

    const script = 'return 1 + 1;';
    const sum = await fixture.rd().executeAtom('execute_script', [script, []]);
    assert.strictEqual(sum, 2);

    await fixture.rd().selectApp(fixture.address());
  });

  it('should wait for a promise that a script returns', async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    const run = (script: string, timeoutMs?: number) => rd.executeAtom('execute_script', [script, []], [], {timeoutMs});

    assert.strictEqual(await run('return Promise.resolve(5);'), 5);
    assert.strictEqual(await run('return new Promise((r) => setTimeout(() => r(9), 50));'), 9);
    assert.deepStrictEqual(await run('return (async () => [1, 2])();'), [1, 2]);
    await assert.rejects(run("return Promise.resolve({get a() { throw 'boom'; }});", 3000), (err: Error) => {
      assert.ok(err instanceof errors.JavaScriptError, err.constructor.name);
      assert.match(err.message, /boom/);
      return true;
    });
    const el = await run('return Promise.resolve(document.body);');
    assert.strictEqual(await rd.executeAtom('execute_script', ['return arguments[0].tagName;', [el]]), 'BODY');
    await assert.rejects(run('return Promise.reject(new Error("boom"));'), (err: Error) => {
      assert.ok(err instanceof errors.JavaScriptError);
      assert.match(err.message, /boom/);
      return true;
    });
    await assert.rejects(run('return new Promise(() => {});', 300), errors.ScriptTimeoutError);
    await assert.rejects(run('return new Promise((r) => setTimeout(() => r(9), 50));', 0), errors.ScriptTimeoutError);
    assert.strictEqual(await run('return 1 + 1;'), 2);
  });

  it('should give a script timeout when the page replaced setTimeout', async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    const script =
      'window.__setTimeout = window.setTimeout; window.setTimeout = () => 0; return new Promise(() => {});';
    try {
      await assert.rejects(rd.executeAtom('execute_script', [script, []], [], {timeoutMs: 300}), (err: Error) => {
        assert.ok(err instanceof errors.ScriptTimeoutError);
        assert.match(err.message, /after 300 ms/);
        return true;
      });
    } finally {
      // only when the page did not change
      await rd.execute('if (window.__setTimeout) { window.setTimeout = window.__setTimeout; } "ok"');
    }
  });

  it('should give the user gesture to a script that returns a promise, with its timeout', async function () {
    await fixture.selectTestPage();
    const rd = fixture.rd();
    const script = 'return Promise.resolve(navigator.userActivation.isActive);';
    // without a gesture first: an activation stays active for a short time
    assert.strictEqual(await rd.executeAtom('execute_script', [script, []], [], {timeoutMs: 5000}), false);
    assert.strictEqual(
      await rd.executeAtom('execute_script', [script, []], [], {timeoutMs: 5000, emulateUserGesture: true}),
      true,
    );
  });

  for (const [name, leave] of [
    ['reloads', 'location.reload();'],
    ['navigates to another page', (url: string) => `location.href = ${JSON.stringify(url)};`],
  ] as const) {
    it(`should stop waiting for a promise when the page ${name}`, async function () {
      await fixture.selectTestPage();
      const rd = fixture.rd();
      const pending = rd.executeAtom('execute_script', ['return new Promise(() => {});', []]);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const leaveScript = typeof leave === 'string' ? leave : leave(fixture.freshUrl());
      await rd.execute(`setTimeout(function () { ${leaveScript} }, 0); "leave";`);
      await assert.rejects(pending, (err: Error) => {
        assert.ok(err instanceof errors.UnknownError);
        assert.match(err.message, /page unload/);
        return true;
      });
    });

    it(`should give an unknown error when the script makes the page ${name} and returns a promise`, async function () {
      await fixture.selectTestPage();
      const leaveScript = typeof leave === 'string' ? leave : leave(fixture.freshUrl());
      // the page can go before Runtime.awaitPromise arrives
      await assert.rejects(
        fixture.rd().executeAtom('execute_script', [`${leaveScript} return new Promise(() => {});`, []]),
        (err: Error) => {
          assert.ok(err instanceof errors.UnknownError, `${err.constructor.name}: ${err.message}`);
          return true;
        },
      );
    });
  }

  it('should be able to get console logs from a remote page', async function () {
    await fixture.selectTestPage();

    const lines: any[] = [];
    // Event listener registration; callback is required by startConsole API
    fixture.rd().startConsole((_err, line) => {
      lines.push(line);
    });

    await fixture.rd().navToUrl('https://google.com');

    await fixture.rd().executeAtom('execute_script', [`console.log('hi from appium')`, []]);

    // wait for the asynchronous console event to come in
    await retryInterval(50, 100, async function () {
      assert.ok(lines.length >= 1);
      assert.strictEqual(lines.filter((line) => line.text === 'hi from appium').length, 1);
    });
  });

  it('should be able to access the shadow DOM', async function (ctx: TestContext) {
    function shadowScript(text: string): string {
      return `return (function (elem) {
  return (function() {
    // element has a shadowRoot property
    if (this.shadowRoot) {
      return this.shadowRoot.querySelector('${text}')
    }
    // fall back to querying the element directly if not
    return this.querySelector('${text}')
  }).call(elem);
}).apply(null, arguments)`;
    }

    await fixture.selectTestPage();

    await fixture.rd().navToUrl(`${fixture.address()}/shadow-dom.html`);

    // make sure the browser supports shadow DOM before running the test
    const shadowDomSupported = await fixture
      .rd()
      .executeAtom('execute_script', ['return !!document.head.createShadowRoot || !!document.head.attachShadow;']);
    if (!shadowDomSupported) {
      return ctx.skip();
    }

    await assert.doesNotReject(
      retryInterval(5, 500, async function () {
        const el1 = await fixture.rd().executeAtom('find_element_fragment', ['class name', 'element']);
        const sEl1 = await fixture.rd().executeAtom('execute_script', [shadowScript('#shadowContent'), [el1]]);
        const sEl2 = await fixture.rd().executeAtom('execute_script', [shadowScript('#shadowSubContent'), [sEl1]]);
        const text = await fixture.rd().executeAtom('get_text', [sEl2]);
        assert.strictEqual(text, 'It is murky in here');

        const root = await fixture.rd().executeAtom('execute_script', ['return arguments[0].shadowRoot;', [el1]]);
        for (const [strategy, value] of [
          ['id', 'shadowSubContent'],
          ['tag name', 'h6'],
        ]) {
          const found = await fixture.rd().executeAtom('find_element_fragment', [strategy, value, root]);
          assert.strictEqual(await fixture.rd().executeAtom('get_text', [found]), 'It is murky in here', strategy);
        }
      }),
    );
  });
});

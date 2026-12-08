import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { DeviceOrientation } from "@appium/coresim";
import sinon from "sinon";

import { enrollBiometric, isBiometricEnrolled, sendBiometricMatch } from "../../lib/extensions/biometric.js";
import { setHidOrientation, setSimulatedHingeAngle } from "../../lib/extensions/duo.js";
import { startJpegStream } from "../../lib/extensions/jpeg-stream.js";
import { addCertificate, addMedia, pushNotification, shake } from "../../lib/extensions/misc.js";
import { getOrientation, setOrientation } from "../../lib/extensions/orientation.js";
import { getPasteboard, setPasteboard } from "../../lib/extensions/pasteboard.js";
import { getDir, getLogDir, getRootDir } from "../../lib/extensions/paths.js";
import { getLaunchDaemonsRoot } from "../../lib/extensions/system-root.js";
import { isVideoRecording, startVideoRecording, stopVideoRecording } from "../../lib/extensions/video-recording.js";
import { startVideoStream } from "../../lib/extensions/video-stream.js";

const UDID = "SIM-EXT-UDID";

describe("simulator extensions", function () {
  let sandbox: sinon.SinonSandbox;
  let sim: any;
  let originalHome: string | undefined;

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    originalHome = process.env.HOME;
    sim = {
      udid: UDID,
      log: {
        info: sandbox.stub(),
        debug: sandbox.stub(),
        warn: sandbox.stub(),
      },
      getRootDir,
      _native: {
        isBiometricEnrolled: sandbox.stub().resolves(true),
        enrollBiometric: sandbox.stub().resolves(),
        sendBiometricMatch: sandbox.stub().resolves(),
        setSimulatedHingeAngle: sandbox.stub().resolves(),
        setHidOrientation: sandbox.stub().resolves(),
        setOrientation: sandbox.stub().resolves(),
        getOrientation: sandbox.stub().resolves(DeviceOrientation.LandscapeLeft),
        getPasteboard: sandbox.stub().resolves("clipboard-text"),
        setPasteboard: sandbox.stub().resolves(),
        shake: sandbox.stub().resolves(),
        addRootCertificate: sandbox.stub().resolves(),
        addCertificate: sandbox.stub().resolves(),
        pushNotification: sandbox.stub().resolves(),
        addMedia: sandbox.stub().resolves(),
        startVideoRecording: sandbox.stub().resolves(),
        stopVideoRecording: sandbox.stub().resolves(),
        isVideoRecording: sandbox.stub().resolves(true),
        startVideoStream: sandbox.stub().resolves({ id: "video-stream" }),
        startJpegStream: sandbox.stub().resolves({ id: "jpeg-stream" }),
        getEnv: sandbox.stub().resolves("/RuntimeRoot"),
      },
    };
  });

  afterEach(function () {
    sandbox.restore();
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
  });

  describe("biometric", function () {
    it("queries, toggles, and sends biometric matches with defaults and overrides", async function () {
      assert.strictEqual(await isBiometricEnrolled.call(sim), true);
      sinon.assert.calledOnceWithExactly(sim._native.isBiometricEnrolled, UDID);

      await enrollBiometric.call(sim);
      await enrollBiometric.call(sim, false);
      assert.deepStrictEqual(
        sim._native.enrollBiometric.getCalls().map((c: sinon.SinonSpyCall) => c.args),
        [
          [UDID, true],
          [UDID, false],
        ],
      );

      await sendBiometricMatch.call(sim);
      await sendBiometricMatch.call(sim, false, "faceId");
      assert.deepStrictEqual(
        sim._native.sendBiometricMatch.getCalls().map((c: sinon.SinonSpyCall) => c.args),
        [
          [UDID, true, "touchId"],
          [UDID, false, "faceId"],
        ],
      );
    });
  });

  describe("duo and orientation", function () {
    it("forwards hinge angle and translates orientation names to native enum values", async function () {
      await setSimulatedHingeAngle.call(sim, 135);
      sinon.assert.calledOnceWithExactly(sim._native.setSimulatedHingeAngle, UDID, 135);

      await setHidOrientation.call(sim, "landscape-right", true);
      sinon.assert.calledOnceWithExactly(sim._native.setHidOrientation, UDID, DeviceOrientation.LandscapeRight, true);

      await setOrientation.call(sim, "portrait-upside-down");
      sinon.assert.calledOnceWithExactly(sim._native.setOrientation, UDID, DeviceOrientation.PortraitUpsideDown);

      assert.strictEqual(await getOrientation.call(sim), "landscape-left");
      sinon.assert.calledOnceWithExactly(sim._native.getOrientation, UDID);
    });

    it("rejects invalid orientations before calling native driver", async function () {
      await assert.rejects(setOrientation.call(sim, "diagonal" as any), /not a valid orientation/);
      await assert.rejects(setHidOrientation.call(sim, "diagonal" as any, false), /not a valid orientation/);
      sinon.assert.notCalled(sim._native.setOrientation);
      sinon.assert.notCalled(sim._native.setHidOrientation);
    });
  });

  describe("pasteboard", function () {
    it("reads and writes pasteboard content", async function () {
      assert.strictEqual(await getPasteboard.call(sim), "clipboard-text");
      sinon.assert.calledOnceWithExactly(sim._native.getPasteboard, UDID);

      await setPasteboard.call(sim, "hello");
      sinon.assert.calledOnceWithExactly(sim._native.setPasteboard, UDID, "hello");
    });
  });

  describe("misc", function () {
    it("performs shake and adds media files", async function () {
      await shake.call(sim);
      sinon.assert.calledOnceWithExactly(sim._native.shake, UDID);

      await addMedia.call(sim, ["/tmp/a.png", "/tmp/b.mp4"]);
      sinon.assert.calledOnceWithExactly(sim._native.addMedia, UDID, ["/tmp/a.png", "/tmp/b.mp4"]);
    });

    it("wraps PEM payload as a Buffer for root and non-root certificates", async function () {
      const pem = "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----";

      assert.strictEqual(await addCertificate.call(sim, pem), true);
      sinon.assert.calledOnce(sim._native.addRootCertificate);
      assert.strictEqual(sim._native.addRootCertificate.firstCall.args[0], UDID);
      assert.ok(Buffer.isBuffer(sim._native.addRootCertificate.firstCall.args[1]));
      assert.strictEqual(sim._native.addRootCertificate.firstCall.args[1].toString(), pem);

      assert.strictEqual(await addCertificate.call(sim, pem, { isRoot: false }), true);
      sinon.assert.calledOnce(sim._native.addCertificate);
      assert.strictEqual(sim._native.addCertificate.firstCall.args[0], UDID);
      assert.ok(Buffer.isBuffer(sim._native.addCertificate.firstCall.args[1]));
      assert.strictEqual(sim._native.addCertificate.firstCall.args[1].toString(), pem);
    });

    it("validates Simulator Target Bundle before delivering push notifications", async function () {
      await assert.rejects(
        pushNotification.call(sim, { aps: { alert: "hi" } }),
        /must contain a 'Simulator Target Bundle' string value/,
      );
      await assert.rejects(
        pushNotification.call(sim, { "Simulator Target Bundle": 123 as any }),
        /must contain a 'Simulator Target Bundle' string value/,
      );
      sinon.assert.notCalled(sim._native.pushNotification);

      const payload = {
        "Simulator Target Bundle": "com.apple.Preferences",
        aps: { alert: "hello", badge: 1 },
      };
      await pushNotification.call(sim, payload);
      sinon.assert.calledOnceWithExactly(sim._native.pushNotification, UDID, "com.apple.Preferences", payload);
    });
  });

  describe("video recording and streaming", function () {
    it("forwards video recording, video stream, and jpeg stream calls with defaults and options", async function () {
      await startVideoRecording.call(sim, "/tmp/out.mp4");
      await startVideoRecording.call(sim, "/tmp/out2.mp4", { fps: 30, audio: true });
      assert.deepStrictEqual(
        sim._native.startVideoRecording.getCalls().map((c: sinon.SinonSpyCall) => c.args),
        [
          [UDID, "/tmp/out.mp4", {}],
          [UDID, "/tmp/out2.mp4", { fps: 30, audio: true }],
        ],
      );

      await stopVideoRecording.call(sim);
      await stopVideoRecording.call(sim, { force: true });
      assert.deepStrictEqual(
        sim._native.stopVideoRecording.getCalls().map((c: sinon.SinonSpyCall) => c.args),
        [
          [UDID, {}],
          [UDID, { force: true }],
        ],
      );

      assert.strictEqual(await isVideoRecording.call(sim), true);
      sinon.assert.calledOnceWithExactly(sim._native.isVideoRecording, UDID);

      assert.deepStrictEqual(await startVideoStream.call(sim), { id: "video-stream" });
      assert.deepStrictEqual(await startVideoStream.call(sim, { fps: 60 }), { id: "video-stream" });
      assert.deepStrictEqual(
        sim._native.startVideoStream.getCalls().map((c: sinon.SinonSpyCall) => c.args),
        [
          [UDID, {}],
          [UDID, { fps: 60 }],
        ],
      );

      assert.deepStrictEqual(await startJpegStream.call(sim), { id: "jpeg-stream" });
      assert.deepStrictEqual(await startJpegStream.call(sim, { quality: 0.8 }), { id: "jpeg-stream" });
      assert.deepStrictEqual(
        sim._native.startJpegStream.getCalls().map((c: sinon.SinonSpyCall) => c.args),
        [
          [UDID, {}],
          [UDID, { quality: 0.8 }],
        ],
      );
    });
  });

  describe("paths and system-root", function () {
    it("resolves simulator root, data, and log directories from HOME", function () {
      const fakeHome = path.join(os.tmpdir(), "appium-fake-home");
      process.env.HOME = fakeHome;

      assert.strictEqual(
        getRootDir.call(sim),
        path.resolve(fakeHome, "Library", "Developer", "CoreSimulator", "Devices"),
      );
      assert.strictEqual(
        getDir.call(sim),
        path.resolve(fakeHome, "Library", "Developer", "CoreSimulator", "Devices", UDID, "data"),
      );
      assert.strictEqual(getLogDir.call(sim), path.resolve(fakeHome, "Library", "Logs", "CoreSimulator", UDID));

      delete process.env.HOME;
      assert.strictEqual(getRootDir.call(sim), path.resolve("", "Library", "Developer", "CoreSimulator", "Devices"));
      assert.strictEqual(getLogDir.call(sim), path.resolve("", "Library", "Logs", "CoreSimulator", UDID));
    });

    it("resolves LaunchDaemons root underneath IPHONE_SIMULATOR_ROOT", async function () {
      const fakeRoot = path.join(os.tmpdir(), "sim-runtime-root");
      sim._native.getEnv.resolves(` ${fakeRoot} `);

      assert.strictEqual(
        await getLaunchDaemonsRoot.call(sim),
        path.resolve(fakeRoot, "System", "Library", "LaunchDaemons"),
      );
    });
  });
});

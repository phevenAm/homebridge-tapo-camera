const test = require("node:test");
const assert = require("node:assert");
const {
  parseProgress,
  isDataLossLine,
  LiveViewStats,
} = require("../dist/liveViewMonitor.js");

test("reads ffmpeg progress", () => {
  const p = parseProgress("frame=30\nfps=14.8\ndrop_frames=2\nspeed=0.98x\nprogress=continue\n");
  assert.deepStrictEqual(p, { fps: 14.8, speed: 0.98, dropFrames: 2 });
  assert.strictEqual(parseProgress("random text"), undefined);
});

test("spots data loss lines only", () => {
  assert.ok(isDataLossLine("[warning] [rtsp @ 0x1] RTP: missed 4 packets"));
  assert.ok(isDataLossLine("[h264 @ 0x2] error while decoding MB 10 20"));
  assert.ok(!isDataLossLine("[info] Stream #0:0: Video: h264"));
});

test("healthy stream gets no warnings and a healthy verdict", () => {
  const s = new LiveViewStats(0);
  s.addProgress({ speed: 1.0, fps: 15 });
  s.addProgress({ speed: 0.99, fps: 15 });
  assert.deepStrictEqual(s.takeWindow(), {});
  assert.match(s.summary(30_000), /after 30s: speed 0\.99x, 15\.0 fps, 0 dropped frames, 0 data errors\. Verdict: looked healthy/);
});

test("slow or lossy stream is reported", () => {
  const s = new LiveViewStats(0);
  s.addProgress({ speed: 0.7, fps: 10 });
  s.addDataLoss();
  assert.deepStrictEqual(s.takeWindow(), { slow: 0.7, loss: 1 });
  assert.match(s.summary(10_000), /Verdict: Pi couldn't keep up/);
});

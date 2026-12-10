"use strict";
/**
 * Watches each live view stream and writes plain-English lines to the log,
 * so we can tell WHY live view chops instead of guessing:
 *
 *  - "can't keep up": ffmpeg is running slower than real time (speed < 1x).
 *    The Pi is too busy, so sound and picture both stutter.
 *  - "losing data": ffmpeg reports missing or broken packets from the camera.
 *    That's the network between the camera and the Pi.
 *
 * It never logs the ffmpeg command (it contains the camera password).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.LiveViewStats = exports.SLOW_SPEED = exports.REPORT_EVERY_MS = void 0;
exports.parseProgress = parseProgress;
exports.isDataLossLine = isDataLossLine;
exports.installLiveViewMonitor = installLiveViewMonitor;
// ffmpeg warnings that mean data from the camera went missing or arrived broken.
const DATA_LOSS = /max delay reached|RTP: missed|RTP: PT=|corrupt|error while decoding|concealing|Packet mismatch|Invalid NAL|no frame!|Non-monotonous DTS|Queue input is backward/i;
exports.REPORT_EVERY_MS = 15_000;
exports.SLOW_SPEED = 0.95;
/** Reads ffmpeg's "-progress pipe:1" block (key=value lines). */
function parseProgress(text) {
    if (!text.includes("progress=")) {
        return undefined;
    }
    const get = (key) => {
        const m = text.match(new RegExp(`(?:^|\\n)${key}=\\s*([0-9.]+)`));
        return m ? Number(m[1]) : undefined;
    };
    return { fps: get("fps"), speed: get("speed"), dropFrames: get("drop_frames") };
}
function isDataLossLine(line) {
    return DATA_LOSS.test(line);
}
/** Running numbers for one live view session. */
class LiveViewStats {
    startedAt;
    speeds = [];
    fpsValues = [];
    windowSpeeds = [];
    windowLoss = 0;
    totalLoss = 0;
    slowWarnings = 0;
    lossWarnings = 0;
    lastDropFrames = 0;
    constructor(now = Date.now()) {
        this.startedAt = now;
    }
    addProgress(p) {
        if (p.speed !== undefined && p.speed > 0) {
            this.speeds.push(p.speed);
            this.windowSpeeds.push(p.speed);
        }
        if (p.fps !== undefined && p.fps > 0) {
            this.fpsValues.push(p.fps);
        }
        if (p.dropFrames !== undefined) {
            this.lastDropFrames = p.dropFrames;
        }
    }
    addDataLoss() {
        this.windowLoss++;
        this.totalLoss++;
    }
    /** What to warn about for the last few seconds. Clears the window. */
    takeWindow() {
        const result = {};
        const avg = average(this.windowSpeeds);
        if (avg !== undefined && avg < exports.SLOW_SPEED) {
            result.slow = avg;
        }
        if (this.windowLoss > 0) {
            result.loss = this.windowLoss;
        }
        this.windowSpeeds = [];
        this.windowLoss = 0;
        return result;
    }
    summary(now = Date.now()) {
        const secs = Math.round((now - this.startedAt) / 1000);
        const speed = average(this.speeds);
        const fps = average(this.fpsValues);
        const verdict = speed !== undefined && speed < exports.SLOW_SPEED
            ? "Pi couldn't keep up"
            : this.totalLoss > 0
                ? "data lost on the way from the doorbell"
                : "looked healthy";
        return (`Live view ended after ${secs}s: ` +
            `speed ${speed !== undefined ? speed.toFixed(2) + "x" : "unknown"}, ` +
            `${fps !== undefined ? fps.toFixed(1) : "?"} fps, ` +
            `${this.lastDropFrames} dropped frames, ` +
            `${this.totalLoss} data errors. Verdict: ${verdict}.`);
    }
}
exports.LiveViewStats = LiveViewStats;
function average(values) {
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : undefined;
}
let installed = false;
/**
 * Wraps camera-ffmpeg's ffmpeg process so every live view is watched.
 * camera-ffmpeg looks the class up on its module each time it starts a stream,
 * so replacing it here is enough. Safe to call more than once.
 */
function installLiveViewMonitor() {
    if (installed) {
        return;
    }
    installed = true;
    // Plain require (not "import * as"), so we change camera-ffmpeg's real module
    // object rather than a copy of it.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("homebridge-camera-ffmpeg/dist/ffmpeg");
    const Original = mod.FfmpegProcess;
    class WatchedFfmpegProcess extends Original {
        constructor(...args) {
            super(...args);
            const cameraName = String(args[0]);
            const log = args[4];
            // The process field is private in the types, but there at runtime.
            const proc = this.process;
            if (!proc?.stdout || !proc.stderr || !log) {
                return;
            }
            const stats = new LiveViewStats();
            log.info("Live view started. Watching sound and picture.", cameraName);
            proc.stdout.on("data", (chunk) => {
                const p = parseProgress(chunk.toString());
                if (p) {
                    stats.addProgress(p);
                }
            });
            let leftover = "";
            proc.stderr.on("data", (chunk) => {
                const lines = (leftover + chunk.toString()).split(/\r?\n/);
                leftover = lines.pop() ?? "";
                for (const line of lines) {
                    if (isDataLossLine(line)) {
                        stats.addDataLoss();
                    }
                }
            });
            const timer = setInterval(() => {
                const w = stats.takeWindow();
                // At most 3 of each warning per session, so the log stays readable.
                if (w.slow !== undefined && stats.slowWarnings < 3) {
                    stats.slowWarnings++;
                    log.warn(`Live view can't keep up: running at ${w.slow.toFixed(2)}x speed. ` +
                        "The Pi is too busy, so sound and picture chop.", cameraName);
                }
                if (w.loss !== undefined && stats.lossWarnings < 3) {
                    stats.lossWarnings++;
                    log.warn(`Live view is losing data from the doorbell: ${w.loss} errors in the last 15s. ` +
                        "This is the network between the doorbell and the Pi.", cameraName);
                }
            }, exports.REPORT_EVERY_MS);
            timer.unref?.();
            proc.once("exit", () => {
                clearInterval(timer);
                log.info(stats.summary(), cameraName);
            });
        }
    }
    mod.FfmpegProcess = WatchedFfmpegProcess;
}
//# sourceMappingURL=liveViewMonitor.js.map
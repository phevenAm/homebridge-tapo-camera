"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OnvifCamera = void 0;
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
const onvif_1 = require("onvif");
const stream_1 = require("stream");
class OnvifCamera {
    log;
    config;
    events;
    device;
    lastMotionValue = false;
    reconnectTimer;
    eventsErrorLogged = false;
    kOnvifPort = 2020;
    constructor(log, config) {
        this.log = log;
        this.config = config;
    }
    async getDevice() {
        return new Promise((resolve, reject) => {
            if (this.device) {
                return resolve(this.device);
            }
            const device = new onvif_1.Cam({
                hostname: this.config.ipAddress,
                username: this.config.streamUser,
                password: this.config.streamPassword,
                port: this.kOnvifPort,
            }, (err) => {
                if (err)
                    return reject(err);
                this.device = device;
                return resolve(this.device);
            });
        });
    }
    get onvifConnected() {
        return !!this.device;
    }
    async getEventEmitter() {
        if (this.events) {
            return this.events;
        }
        this.events = new stream_1.EventEmitter();
        try {
            await this.startOnvifListener();
        }
        catch (err) {
            this.log.error("Failed to start ONVIF listener, will retry later", err);
        }
        return this.events;
    }
    async restartOnvifConnection() {
        if (!this.events) {
            return false;
        }
        this.log.debug("Restarting ONVIF connection...");
        if (this.device) {
            this.device.removeAllListeners("event");
            this.device.removeAllListeners("eventsError");
            this.device = undefined;
        }
        try {
            await this.startOnvifListener();
            return true;
        }
        catch (err) {
            this.log.error("Failed to restart ONVIF connection", err);
            return false;
        }
    }
    async startOnvifListener() {
        const onvifDevice = await this.getDevice();
        this.log.debug("Starting ONVIF listener...");
        // The onvif library stops asking the camera for events after some errors
        // and never starts again, so motion and person events would silently stop.
        onvifDevice.on("eventsError", (err) => this.onEventsError(err));
        onvifDevice.on("event", (event) => {
            this.log.debug("ONVIF event", event?.topic?._);
            this.eventsErrorLogged = false;
            if (event?.topic?._?.match(/RuleEngine\/CellMotionDetector\/Motion$/)) {
                const motion = event.message.message.data.simpleItem.$.Value;
                if (motion !== this.lastMotionValue) {
                    this.lastMotionValue = Boolean(motion);
                    if (this.events) {
                        this.events.emit("motion", motion);
                    }
                }
                return;
            }
            // Person detection. Tapo firmware uses several topics for this
            // (PeopleDetector/People, TPSmartEventDetector/TPSmartEvent,
            // CellMotionDetector/People...), but all of them carry an "IsPeople"
            // data item, so we look for that instead of a fixed topic.
            // Every yes and no is passed on, not just changes: if one "no" goes
            // missing, the next "yes" must still turn the sensor on.
            const person = OnvifCamera.findDataItem(event, "IsPeople");
            if (person !== undefined) {
                this.events?.emit("person", person === true || person === "true");
            }
        });
    }
    /** Reconnects 30 s after the onvif library reports an events error. */
    onEventsError(err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (!this.eventsErrorLogged) {
            this.eventsErrorLogged = true;
            this.log.warn(`Lost the camera's live motion and person events (${reason}). Reconnecting in 30 seconds.`);
        }
        else {
            this.log.debug("ONVIF events error", reason);
        }
        if (this.reconnectTimer) {
            return;
        }
        this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = undefined;
            void this.restartOnvifConnection();
        }, 30_000);
        this.reconnectTimer.unref?.();
    }
    /**
     * Returns the value of a named ONVIF data item, or undefined if the event
     * doesn't have it. The onvif library gives a single object when there is one
     * item and an array when there are several.
     */
    static findDataItem(event, name) {
        const raw = event?.message?.message?.data?.simpleItem;
        const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
        for (const item of items) {
            const attrs = item?.$;
            if (attrs?.Name === name) {
                return attrs.Value;
            }
        }
        return undefined;
    }
    async getDeviceInfo() {
        const onvifDevice = await this.getDevice();
        return new Promise((resolve, reject) => {
            onvifDevice.getDeviceInformation((err, deviceInformation) => {
                if (err)
                    return reject(err);
                resolve(deviceInformation);
            });
        });
    }
}
exports.OnvifCamera = OnvifCamera;
//# sourceMappingURL=onvifCamera.js.map
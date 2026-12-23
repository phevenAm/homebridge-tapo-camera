import { Logging } from "homebridge";
import { CameraConfig } from "./cameraAccessory";
import {
  DeviceInformation,
  NotificationMessage,
  Cam as ICam,
} from "./types/onvif";
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { Cam } from "onvif";
import { EventEmitter } from "stream";

// Error codes the onvif library already retries by itself (lib/events.js).
const LIBRARY_RETRIES = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH"]);

export class OnvifCamera {
  private events: EventEmitter | undefined;
  private device: Cam | undefined;
  private lastMotionValue = false;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private connecting: Promise<void> | undefined;
  private eventsErrorLogged = false;

  private readonly kOnvifPort = 2020;

  constructor(
    protected readonly log: Logging,
    protected readonly config: CameraConfig
  ) {}

  private async getDevice(): Promise<ICam> {
    return new Promise((resolve, reject) => {
      if (this.device) {
        return resolve(this.device);
      }

      const device: ICam = new Cam(
        {
          hostname: this.config.ipAddress,
          username: this.config.streamUser,
          password: this.config.streamPassword,
          port: this.kOnvifPort,
        },
        (err: Error) => {
          if (err) return reject(err);
          this.device = device;
          return resolve(this.device);
        }
      );
    });
  }

  /** True when connected, or while a connection is being made. */
  get onvifConnected(): boolean {
    return !!this.device || !!this.connecting;
  }

  async getEventEmitter() {
    if (this.events) {
      return this.events;
    }

    this.events = new EventEmitter();
    try {
      await this.connectListener();
    } catch (err) {
      this.log.error("Failed to start ONVIF listener, will retry later", err);
    }

    return this.events;
  }

  async restartOnvifConnection(): Promise<boolean> {
    if (!this.events) {
      return false;
    }
    // Only one connection at a time. Several callers used to start one each,
    // and the camera dropped them all ("socket hang up").
    if (this.connecting) {
      return this.connecting.then(
        () => true,
        () => false
      );
    }
    this.log.debug("Restarting ONVIF connection...");
    if (this.device) {
      // With no "event" listeners left, the onvif library stops asking this
      // old connection for events and unsubscribes it.
      this.device.removeAllListeners("event");
      this.device.removeAllListeners("eventsError");
      this.device = undefined;
    }
    try {
      await this.connectListener();
      return true;
    } catch (err) {
      this.log.error("Failed to restart ONVIF connection", err);
      return false;
    }
  }

  private connectListener(): Promise<void> {
    if (!this.connecting) {
      this.connecting = this.startOnvifListener().finally(() => {
        this.connecting = undefined;
      });
    }
    return this.connecting;
  }

  private async startOnvifListener() {
    const onvifDevice = await this.getDevice();

    this.log.debug("Starting ONVIF listener...");

    // The onvif library stops asking the camera for events after some errors
    // and never starts again, so motion and person events would silently stop.
    onvifDevice.on("eventsError", (err: unknown) => this.onEventsError(err));

    onvifDevice.on("event", (event: NotificationMessage) => {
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

  /**
   * The onvif library retries network errors by itself. After other errors
   * it can stop asking the camera for events for good, so reconnect 30 s later.
   */
  private onEventsError(err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    const code = (err as { code?: unknown } | undefined)?.code;
    if (typeof code === "string" && LIBRARY_RETRIES.has(code)) {
      this.log.debug("ONVIF events error, the onvif library will retry", reason);
      return;
    }
    if (!this.eventsErrorLogged) {
      this.eventsErrorLogged = true;
      this.log.warn(
        `Lost the camera's live motion and person events (${reason}). Reconnecting in 30 seconds.`
      );
    } else {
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
  static findDataItem(
    event: NotificationMessage | undefined,
    name: string
  ): unknown {
    const raw = (
      event?.message?.message?.data as { simpleItem?: unknown } | undefined
    )?.simpleItem;
    const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
    for (const item of items) {
      const attrs = (item as { $?: { Name?: string; Value?: unknown } })?.$;
      if (attrs?.Name === name) {
        return attrs.Value;
      }
    }
    return undefined;
  }

  async getDeviceInfo(): Promise<DeviceInformation> {
    const onvifDevice = await this.getDevice();
    return new Promise((resolve, reject) => {
      onvifDevice.getDeviceInformation((err, deviceInformation) => {
        if (err) return reject(err);
        resolve(deviceInformation);
      });
    });
  }
}

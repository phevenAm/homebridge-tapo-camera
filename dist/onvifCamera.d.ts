import { Logging } from "homebridge";
import { CameraConfig } from "./cameraAccessory";
import { DeviceInformation, NotificationMessage } from "./types/onvif";
import { EventEmitter } from "stream";
export declare class OnvifCamera {
    protected readonly log: Logging;
    protected readonly config: CameraConfig;
    private events;
    private device;
    private lastMotionValue;
    private reconnectTimer;
    private connecting;
    private eventsErrorLogged;
    private readonly kOnvifPort;
    constructor(log: Logging, config: CameraConfig);
    private getDevice;
    /** True when connected, or while a connection is being made. */
    get onvifConnected(): boolean;
    getEventEmitter(): Promise<EventEmitter<any>>;
    restartOnvifConnection(): Promise<boolean>;
    private connectListener;
    private startOnvifListener;
    /**
     * The onvif library retries network errors by itself. After other errors
     * it can stop asking the camera for events for good, so reconnect 30 s later.
     */
    private onEventsError;
    /**
     * Returns the value of a named ONVIF data item, or undefined if the event
     * doesn't have it. The onvif library gives a single object when there is one
     * item and an array when there are several.
     */
    static findDataItem(event: NotificationMessage | undefined, name: string): unknown;
    getDeviceInfo(): Promise<DeviceInformation>;
}

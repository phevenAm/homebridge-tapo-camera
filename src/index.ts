import { API } from "homebridge";
import { CameraPlatform } from "./cameraPlatform";
import { PLATFORM_NAME } from "./pkg";
import { installLiveViewMonitor } from "./liveViewMonitor";

export = (api: API) => {
  installLiveViewMonitor();
  api.registerPlatform(PLATFORM_NAME, CameraPlatform);
};

"use strict";
const cameraPlatform_1 = require("./cameraPlatform");
const pkg_1 = require("./pkg");
const liveViewMonitor_1 = require("./liveViewMonitor");
module.exports = (api) => {
    (0, liveViewMonitor_1.installLiveViewMonitor)();
    api.registerPlatform(pkg_1.PLATFORM_NAME, cameraPlatform_1.CameraPlatform);
};
//# sourceMappingURL=index.js.map
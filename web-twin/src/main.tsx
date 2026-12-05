import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { isAndroidHostAvailable } from "./adapters/androidBridge";
import { webLog } from "./adapters/webLog";
import { installViewportHeightFallback } from "./app/viewport";
import "./index.css";
import "./styles/mobile.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

webLog.info(
  "boot",
  JSON.stringify({
    href: window.location.href,
    innerSize: [window.innerWidth, window.innerHeight],
    dpr: window.devicePixelRatio,
    androidHost: isAndroidHostAvailable(),
    ua: navigator.userAgent,
  })
);
window.addEventListener("error", (event) => {
  webLog.error("uncaught error", event.message, event.filename, event.lineno);
});
window.addEventListener("unhandledrejection", (event) => {
  webLog.error("unhandled rejection", String(event.reason));
});
installViewportHeightFallback();

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>
);

/**
 * 视口高度兜底。
 *
 * 部分 Android WebView 环境下，`100vh` / `100dvh` / 根元素 `height: 100%` 会解析为 0，
 * 而 `window.innerHeight` 是正确的，导致全屏应用壳高度塌陷成黑屏。
 * 启动时探测一次：若视口单位正常则不做任何处理；否则用 `innerHeight` 显式钉住根元素高度，
 * 并在尺寸变化时同步更新。
 */

import { webLog } from "../adapters/webLog";

function measureViewportHeightUnit(): number {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;left:0;top:0;visibility:hidden;pointer-events:none;height:100vh";
  document.documentElement.appendChild(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height;
}

export function installViewportHeightFallback(): void {
  const vh = measureViewportHeightUnit();
  if (vh > 0) {
    webLog.info(`viewport ok: 100vh=${vh} innerHeight=${window.innerHeight}`);
    return;
  }

  webLog.warn(
    `viewport height units resolve to 0 (100vh=${vh}, innerHeight=${window.innerHeight}); ` +
      "pinning <html> height to innerHeight"
  );
  const apply = () => {
    const height = window.innerHeight;
    document.documentElement.style.height = `${height}px`;
    webLog.info(`viewport fallback applied: html height=${height}px`);
  };
  apply();
  window.addEventListener("resize", apply);
  window.visualViewport?.addEventListener("resize", apply);
}

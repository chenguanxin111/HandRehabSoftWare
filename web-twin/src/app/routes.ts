/**
 * 轻量哈希路由（零依赖）：
 * - 兼容 Android `WebViewAssetLoader` 的单页离线托管，无需为子路径配置回退；
 * - 系统返回键 / 浏览器返回天然可用，配合 `goBack` 回到上一页。
 */

import { useEffect, useState } from "react";

import { webLog } from "../adapters/webLog";

export type TabPath = "/train" | "/assistant" | "/archive";
export type RoutePath =
  | TabPath
  | "/twin"
  | "/games"
  | "/game"
  | "/table-tennis"
  | "/report"
  | "/plan"
  | "/lab"
  | "/glove-preview";

export interface ParsedRoute {
  path: RoutePath;
  query: URLSearchParams;
}

export const TAB_PATHS: readonly TabPath[] = [
  "/train",
  "/assistant",
  "/archive",
];

const KNOWN_PATHS: readonly string[] = [
  ...TAB_PATHS,
  "/twin",
  "/games",
  "/game",
  "/table-tennis",
  "/report",
  "/plan",
  "/lab",
  "/glove-preview",
];

export function parseRoute(hash: string): ParsedRoute {
  const raw = hash.replace(/^#/, "") || "/train";
  const [pathPart, queryPart = ""] = raw.split("?");
  const path = pathPart.startsWith("/") ? pathPart : `/${pathPart}`;
  return {
    path: (KNOWN_PATHS.includes(path) ? path : "/train") as RoutePath,
    query: new URLSearchParams(queryPart),
  };
}

export interface NavigateOptions {
  /** 替换当前历史记录（用于底部 Tab 之间切换）。 */
  replace?: boolean;
}

/** 页面内导航：`navigate("/twin?mode=pinch")`。 */
export function navigate(to: string, options: NavigateOptions = {}): void {
  const hash = to.startsWith("#") ? to : `#${to}`;
  if (window.location.hash === hash) {
    webLog.info(`navigate noop (already at ${hash})`);
    return;
  }
  webLog.info(`navigate ${window.location.hash} -> ${hash} replace=${Boolean(options.replace)}`);
  if (options.replace) {
    window.history.replaceState({ handrehab: "replace" }, "", hash);
  } else {
    window.history.pushState({ handrehab: "push" }, "", hash);
  }
  // pushState/replaceState 不会自动触发 hashchange，需手动派发
  window.dispatchEvent(new Event("hashchange"));
}

/** 返回上一页；当前页是通过push进入，否则回到 [fallback]。 */
export function goBack(fallback: string): void {
  const state = window.history.state as { handrehab?: string } | null;
  webLog.info(`goBack from ${window.location.hash} historyState=${JSON.stringify(state)} len=${window.history.length}`);
  if (state?.handrehab === "push") {
    window.history.back();
  } else {
    navigate(fallback, { replace: true });
  }
}

export function useHashRoute(): ParsedRoute {
  const [hash, setHash] = useState(() => {
    if (!window.location.hash) {
      webLog.info("route init: no hash, defaulting to #/train");
      window.history.replaceState(null, "", "#/train");
    } else {
      webLog.info(`route init: ${window.location.hash}`);
    }
    return window.location.hash || "#/train";
  });

  useEffect(() => {
    const onChange = () => {
      const next = window.location.hash || "#/train";
      webLog.info(`route change -> ${next}`);
      setHash(next);
    };
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);

  return parseRoute(hash);
}

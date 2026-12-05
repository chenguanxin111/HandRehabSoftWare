/**
 * 帧源上下文：整个手机壳共享同一个 `useFrameSource` 实例，
 * 保证 Android 桥接只注册一次，P02 与首页读到同一份数据源状态。
 */

import { createContext, useContext, type ReactNode } from "react";

import {
  useFrameSource,
  type UseFrameSourceResult,
} from "../adapters/frameSource";

const FrameSourceContext = createContext<UseFrameSourceResult | null>(null);

export function FrameSourceProvider({ children }: { children: ReactNode }) {
  // M2–M3 手机单机壳：禁用 WebSocket，保证零后端、零外网
  const source = useFrameSource("right", { enableWebSocket: false });
  return (
    <FrameSourceContext.Provider value={source}>
      {children}
    </FrameSourceContext.Provider>
  );
}

export function useFrameSourceApi(): UseFrameSourceResult {
  const source = useContext(FrameSourceContext);
  if (!source) {
    throw new Error("useFrameSourceApi must be used inside FrameSourceProvider");
  }
  return source;
}

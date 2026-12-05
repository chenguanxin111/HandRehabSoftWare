/**
 * “AI 助手” / “档案” Tab 的占位页：M2 仅呈现简洁优雅的“下一阶段开放”卡片，
 * 不堆砌说明文字。对应页面将在 M3 填满。
 */

import { Bot, Lock } from "lucide-react";

import type { TabPath } from "../app/routes";

const COPY: Record<Exclude<TabPath, "/train">, { title: string; hint: string }> = {
  "/assistant": {
    title: "AI 康复助手",
    hint: "方案微调与动作答疑，下一阶段开放",
  },
  "/archive": {
    title: "康复档案",
    hint: "训练记录与 3D 回放，下一阶段开放",
  },
};

export function PlaceholderPage({ tab }: { tab: Exclude<TabPath, "/train"> }) {
  const copy = COPY[tab];
  return (
    <div className="ph">
      <div className="ph-card">
        <span className="ph-icon" aria-hidden="true">
          <Bot size={30} />
        </span>
        <h2 className="ph-title">{copy.title}</h2>
        <p className="ph-hint">
          <Lock size={14} />
          {copy.hint}
        </p>
      </div>
    </div>
  );
}

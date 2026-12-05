/**
 * 底部 3 个主 Tab：训练 / AI 助手 / 档案（对齐 P01 设计稿底栏）。
 * 沉浸二级页（P02/P03/P04/P05b）不渲染底栏。
 */

import { Bot, Dumbbell, TrendingUp } from "lucide-react";

import type { TabPath } from "../app/routes";

const TABS: readonly { path: TabPath; label: string; Icon: typeof Dumbbell }[] = [
  { path: "/train", label: "训练", Icon: Dumbbell },
  { path: "/assistant", label: "AI 助手", Icon: Bot },
  { path: "/archive", label: "档案", Icon: TrendingUp },
];

export function BottomTabBar({
  active,
  onSelect,
}: {
  active: TabPath;
  onSelect: (path: TabPath) => void;
}) {
  return (
    <nav className="m-tabs" aria-label="主导航">
      {TABS.map(({ path, label, Icon }) => {
        const isActive = path === active;
        return (
          <button
            key={path}
            type="button"
            className={`m-tab ${isActive ? "is-active" : ""}`}
            aria-current={isActive ? "page" : undefined}
            onClick={() => onSelect(path)}
          >
            <span className="m-tab-icon">
              <Icon size={22} strokeWidth={2.1} />
            </span>
            <span className="m-tab-label">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}

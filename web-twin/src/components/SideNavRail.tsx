/**
 * 桌面/平板横版左侧竖向导航 rail（≥1024px 显示，手机端隐藏）。
 * 与 BottomTabBar 一一对应（训练 / AI 助手 / 档案），仅布局形态不同。
 */

import { Bot, Dumbbell, TrendingUp } from "lucide-react";

import type { TabPath } from "../app/routes";

const ITEMS: readonly { path: TabPath; label: string; Icon: typeof Dumbbell }[] = [
  { path: "/train", label: "训练", Icon: Dumbbell },
  { path: "/assistant", label: "AI 助手", Icon: Bot },
  { path: "/archive", label: "档案", Icon: TrendingUp },
];

export function SideNavRail({
  active,
  onSelect,
}: {
  active: TabPath;
  onSelect: (path: TabPath) => void;
}) {
  return (
    <aside className="app-rail" aria-label="主导航">
      <div className="app-rail-brand">
        <span className="app-rail-logo" aria-hidden="true">
          <svg viewBox="0 0 28 28" width="22" height="22">
            <g fill="none" stroke="#fff" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8.6 18.2 L5.1 13.4" strokeWidth="2.4" />
              <path d="M9.6 14.5 L8.8 7.8" strokeWidth="2.2" />
              <path d="M12.8 13.8 L12.8 5.4" strokeWidth="2.3" />
              <path d="M16.0 14.1 L16.6 6.8" strokeWidth="2.2" />
              <path d="M18.9 15.4 L20.0 9.6" strokeWidth="2.0" />
            </g>
            <path
              d="M8.2 14.2 C10.4 13.2, 17.6 13.2, 20.0 14.8 L20.0 17.8 C20.0 21.5, 17.4 23.8, 13.9 23.8 C10.6 23.8, 8.2 21.5, 8.2 18.0 Z"
              fill="#fff"
            />
          </svg>
        </span>
        <span className="app-rail-name">AI 绕指柔</span>
      </div>

      <nav className="app-rail-nav">
        {ITEMS.map(({ path, label, Icon }) => {
          const isActive = path === active;
          return (
            <button
              key={path}
              type="button"
              className={`app-rail-item ${isActive ? "is-active" : ""}`}
              aria-current={isActive ? "page" : undefined}
              onClick={() => onSelect(path)}
            >
              <span className="app-rail-ico">
                <Icon size={20} strokeWidth={2.1} />
              </span>
              <span className="app-rail-label">{label}</span>
            </button>
          );
        })}
      </nav>

      <div className="app-rail-foot">
        <span className="app-rail-dot" />
        <span>AI 居家康复系统</span>
      </div>
    </aside>
  );
}

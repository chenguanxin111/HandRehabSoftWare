/**
 * 通用底部弹层：承载 `ⓘ` 数据来源说明、手套提示、训练摘要等次要信息，
 * 保证主视图不堆砌小字。
 */

import { X } from "lucide-react";
import type { ReactNode } from "react";

export interface InfoRow {
  label: string;
  value: ReactNode;
}

export function BottomSheet({
  open,
  title,
  tone = "light",
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  tone?: "light" | "dark";
  onClose: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className={`sheet sheet-${tone}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-handle" />
        <header className="sheet-head">
          <h3 className="sheet-title">{title}</h3>
          <button
            type="button"
            className="sheet-close"
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={18} />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

export function InfoList({ rows }: { rows: InfoRow[] }) {
  return (
    <dl className="info-list">
      {rows.map((row) => (
        <div className="info-row" key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * P02 数字孪生训练页辅助子组件：精简指标卡与摄像头翻转图标。
 */

export function MetricCard({
  label,
  value,
  unit,
  tone,
}: {
  label: string;
  value: number | null;
  unit?: string;
  tone: "sky" | "cyan" | "green";
}) {
  return (
    <div className={`p2-metric tone-${tone}`}>
      <span className="p2-metric-label">{label}</span>
      <strong className="p2-metric-value">
        {value === null ? "--" : value}
        {value !== null && unit && <small>{unit}</small>}
      </strong>
    </div>
  );
}

export function FlipCameraIcon({ facing }: { facing: "rear" | "front" }) {
  return (
    <svg
      viewBox="0 0 22 22"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ transform: facing === "front" ? "scaleX(-1)" : undefined }}
    >
      <path d="M16.5 8.5 A6.5 6.5 0 0 0 5.3 5.5" />
      <polyline points="17 4.8 16.5 8.5 12.8 8" />
      <path d="M3.5 11.5 A6.5 6.5 0 0 0 14.7 14.5" />
      <polyline points="3 15.2 3.5 11.5 7.2 12" />
    </svg>
  );
}

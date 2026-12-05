/**
 * P03《抓取苹果》场景矢量插画组件（枝头红苹果 + 编织果篮）。
 */

export function OrchardAppleSvg() {
  return (
    <svg viewBox="0 0 64 64" width="60" height="60" aria-hidden="true">
      <defs>
        <radialGradient id="p3-apple-rad" cx="34%" cy="30%" r="65%">
          <stop offset="0%" stopColor="#FDA4AF" />
          <stop offset="40%" stopColor="#EF4444" />
          <stop offset="100%" stopColor="#B91C1C" />
        </radialGradient>
      </defs>
      <path
        d="M32 19 C32 13, 34 9, 38 7"
        fill="none"
        stroke="#A16207"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <path
        d="M34 15 C38 8, 46 7, 50 11 C47 17, 40 18, 34 15 Z"
        fill="#22C55E"
      />
      <path
        d="M32 20 C24 16, 12 18, 11 31 C10 45, 19 57, 27 57 C30 57, 31 55, 32 55 C33 55, 34 57, 37 57 C45 57, 54 45, 53 31 C52 18, 40 16, 32 20 Z"
        fill="url(#p3-apple-rad)"
      />
      <path
        d="M20 26 C18 30, 17.5 35, 19 39"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth="3.2"
        strokeLinecap="round"
        opacity="0.55"
      />
    </svg>
  );
}

export function OrchardBasketSvg({
  count,
  bounceKey,
}: {
  count: number;
  bounceKey: number;
}) {
  const miniCoords = [
    [24, 24],
    [39, 23],
    [54, 24],
    [31, 16],
    [46, 16],
    [20, 18],
    [58, 18],
    [39, 11],
  ];
  return (
    <svg
      key={`basket-${bounceKey}`}
      viewBox="0 0 80 62"
      width="74"
      height="58"
      className={bounceKey > 0 ? "p3-basket-bounce" : undefined}
    >
      {miniCoords.slice(0, count).map(([cx, cy], idx) => (
        <circle
          key={idx}
          cx={cx}
          cy={cy}
          r="7.5"
          fill="#EF4444"
          stroke="#991B1B"
          strokeWidth="1"
        />
      ))}
      <path
        d="M10 26 L70 26 L62 54 C61 57, 58 59, 54 59 L26 59 C22 59, 19 57, 18 54 Z"
        fill="#B45309"
        stroke="#F59E0B"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <rect
        x="6"
        y="21"
        width="68"
        height="7"
        rx="3.5"
        fill="#D97706"
        stroke="#FBBF24"
        strokeWidth="1.5"
      />
      <path
        d="M24 28 L27 57 M40 28 L40 57 M56 28 L53 57"
        stroke="#92400E"
        strokeWidth="1.8"
      />
      <path
        d="M14 40 L66 40 M17 50 L63 50"
        stroke="#92400E"
        strokeWidth="1.6"
      />
    </svg>
  );
}

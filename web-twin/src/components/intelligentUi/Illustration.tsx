import { createContext, useContext, useId, type ReactNode } from "react";

const Paint = createContext("");
export function usePaint() {
  const prefix = useContext(Paint);
  return (name: string) => `url(#${prefix}-${name})`;
}

const palettes = {
  ice: ["#EDF7FF", "#DCEAFF", "#EDE9FF"],
  dawn: ["#FFF5E7", "#FFE6D7", "#FFE5ED"],
  mint: ["#EAFAFB", "#DFF3FC", "#E8E8FF"],
};
const gradients: Record<string, string[]> = {
  skin: ["#FFE8CE", "#FFCFAD", "#F69A7A"],
  side: ["#FFE3C6", "#FFBF99", "#ED876B"],
  fold: ["#FFF0D8", "#FFC7A2", "#F99275"],
  cuff: ["#71BEFF", "#477BFA", "#6149D9"],
  glass: ["#FEFFFF", "#CBEBFF", "#86A9FA"],
  lagoon: ["#6FEADC", "#28C1CA", "#1886D2"],
  sun: ["#FFF59E", "#FFBA61", "#FF7975"],
  lilac: ["#C4ACFF", "#9277FC", "#5E48D9"],
  coral: ["#FFBA8F", "#FF857F", "#E95F72"],
};
export function Star({
  x,
  y,
  r = 5,
  color = "#FFF",
}: {
  x: number;
  y: number;
  r?: number;
  color?: string;
}) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${r / 10})`}
      fill={color}
      d="M0 -10Q1 -1 10 0Q1 1 0 10Q-1 1 -10 0Q-1 -1 0 -10"
    />
  );
}

export function Plate({
  children,
  label,
  tone = "ice",
  interactive = false,
  map = false,
}: {
  children: ReactNode;
  label: string;
  tone?: keyof typeof palettes;
  interactive?: boolean;
  map?: boolean;
}) {
  const id = useId().replace(/[^a-z0-9_-]/gi, "");
  const url = (name: string) => `url(#${id}-${name})`;
  return (
    <Paint.Provider value={id}>
      <svg
        className={map ? "iui-hand-map-svg" : "iui-svg"}
        viewBox="0 0 320 174"
        role={interactive ? "group" : "img"}
        aria-label={label}
        strokeLinejoin="round"
        strokeLinecap="round"
      >
        <title>{label}</title>
        <defs>
          {Object.entries({ ...gradients, field: palettes[tone] }).map(([key, colors]) => (
            <linearGradient
              key={key}
              id={id + "-" + key}
              x1="0"
              y1="0"
              x2={key === "fold" ? ".12" : "1"}
              y2={key === "cuff" ? ".3" : "1"}
            >
              {colors.map((c, i) => (
                <stop key={i} offset={i / 2} stopColor={c} />
              ))}
            </linearGradient>
          ))}
          <radialGradient id={id + "-shadow"}>
            <stop stopColor="#4E61B8" stopOpacity=".24" />
            <stop offset="1" stopColor="#5568B9" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={id + "-light"}>
            <stop stopColor="#FFF" />
            <stop offset="1" stopColor="#FFF" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="320" height="174" rx="18" fill={url("field")} />
        <ellipse cx="120" cy="80" rx="186" ry="124" fill={url("light")} opacity=".75" />
        <g fill="none" stroke="#fff" strokeWidth="1.3" opacity=".68">
          <circle cx="64" cy="106" r="93" />
          <circle cx="288" cy="42" r="65" />
        </g>
        <Star x={22} y={30} r={6} />
        <Star x={297} y={141} r={7} />
        <circle cx={281} cy={21} r={3.2} fill="#FFF" opacity=".92" />
        {children}
      </svg>
    </Paint.Provider>
  );
}

export function Target({
  x,
  y,
  r = 8,
  color = "#316AF5",
}: {
  x: number;
  y: number;
  r?: number;
  color?: string;
}) {
  return (
    <g transform={`translate(${x} ${y})`} pointerEvents="none">
      <circle className="iui-ripple" r={r * 1.7} fill={color} opacity=".18" />
      <circle r={r} fill={color} stroke="white" strokeWidth="2.3" />
      <circle r={r * 0.39} fill="white" />
    </g>
  );
}

export function Label({
  x,
  y,
  children,
  color = "#203960",
  size = 15,
}: {
  x: number;
  y: number;
  children: ReactNode;
  color?: string;
  size?: number;
}) {
  return (
    <text x={x} y={y} fill={color} fontSize={size} fontWeight="700" textAnchor="middle">
      {children}
    </text>
  );
}
export function Arrow({ x, y, reverse = false }: { x: number; y: number; reverse?: boolean }) {
  return (
    <g
      transform={`translate(${x} ${y}) scale(${reverse ? -1 : 1} 1)`}
      stroke="#4979E7"
      strokeWidth="3"
      fill="none"
    >
      <path d="M-14 0H13M6 -7L13 0L6 7" />
      <path opacity=".45" d="M-5 -6L1 0L-5 6" />
    </g>
  );
}

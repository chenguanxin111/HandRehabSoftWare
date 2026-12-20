import { useId, type ReactNode } from "react";
import type { TrainingHand, FingerStatus } from "../../types/protocol";
import { usePaint, Target } from "./Illustration";

export const fingers = ["拇指", "食指", "中指", "无名指", "小指"];
export const tips = [
  [10, 77],
  [34, 25],
  [57, 13],
  [81, 21],
  [104, 43],
];
export const stateNames = { green: "舒展", yellow: "待加强", red: "需关注", none: "暂无状态" };
const colors = { green: "#009B89", yellow: "#EA930C", red: "#EE5863", none: "#6584BF" };
export type HandProps = {
  hand?: TrainingHand | null;
  fingerStatus?: readonly (FingerStatus | "none")[] | null;
  activeFinger?: number | null;
  onSelectFinger?: (idx: number) => void;
};
export function PlaceHand({
  x,
  y,
  scale = 1,
  hand,
  children,
}: {
  x: number;
  y: number;
  scale?: number;
  hand?: TrainingHand | null;
  children: ReactNode;
}) {
  return (
    <g
      transform={`translate(${x} ${y}) scale(${hand === "left" ? -scale : scale} ${scale}) translate(-60 0)`}
    >
      {children}
    </g>
  );
}
const edge = "#C66D58";
function Cuff() {
  const paint = usePaint();
  return (
    <g>
      <path d="M42 127 Q64 131 90 127L94 154H38Z" fill={paint("cuff")} />
      <path d="M44 129Q66 133 89 129" fill="none" stroke="#3F52CF" strokeWidth="4" opacity=".38" />
      <path
        d="M39 132 Q39 128 43 128 Q65 132 89 128 Q93 127 93 132L94 140Q68 145 38 140Z"
        fill={paint("cuff")}
        stroke="#4363D2"
      />
      <path d="M41 130Q66 134 91 130" stroke="#DEEEFF" strokeWidth="1.6" fill="none" />
      {Array.from({ length: 12 }, (_, i) => (
        <path
          key={i}
          d={`M${43 + i * 4.2} ${132 + 2 * Math.sin(i * 0.28)}v6`}
          stroke="#FFF"
          strokeWidth="1.4"
          opacity=".32"
        />
      ))}
    </g>
  );
}

// Palm view. Each fingertip, motion trace and hit area shares the same coordinates.
const paths = [
  "M42 116Q31 108 24 99L5 81C-3 74 4 63 14 70Q24 76 32 84Q36 87 36 78",
  "L26 28C23 14 38 10 42 24L51 64Q52 69 53 62L49 14",
  "C48 0 65 -1 65 14L67 62Q67 68 69 63L74 20",
  "C76 6 92 10 89 25L84 67Q84 74 88 67L98 40",
  "C103 28 116 35 111 48L99 86Q98 105 90 115Q85 121 87 136",
];
const contour = paths.join(" ") + "L46 136Q47 122 42 116Z";
const crease =
  "M38 87Q49 90 54 109M45 77Q62 73 85 81M65 89Q79 83 93 85M52 120Q66 123 80 120M16 88l4 -5M31 38l10 -2M36 55l9 -2M54 30l8 -.2M55 49l8 -.2M76 36l8 1M74 53l8 1M98 54l7 3M94 65l7 3";
export function OpenPalm({
  fingerStatus,
  activeFinger,
  onSelectFinger,
  mode = "plain",
}: HandProps & { mode?: "plain" | "map" | "link" }) {
  const paint = usePaint();
  const active = activeFinger ?? -1;
  const traces = tips.map(
    ([x, y], i) =>
      `M${x} ${y} Q${[38, 45, 60, 75, 92][i]} ${[98, 77, 75, 77, 86][i]} ${[42, 48, 61, 73, 84][i]} ${i === 0 ? 109 : 85} Q${65 + (i - 2) * 6} 111 ${65 + (i - 2) * 3} 124`,
  );
  return (
    <g>
      <path d={contour} fill={paint("skin")} stroke={edge} strokeWidth="1.35" />
      <path
        d="M43 115Q31 105 22 95L8 81Q33 98 48 101Q51 108 64 113Q86 118 97 91Q94 108 88 116Q83 124 86 131H47Z"
        fill="#DE644B"
        opacity=".2"
      />
      <path
        d="M7 73Q11 69 21 79M39 78L29 27Q28 21 32 20M57 57L52 14Q52 9 56 8M73 61L78 21Q79 16 82 16M91 68L102 40Q103 38 105 38"
        stroke="white"
        strokeOpacity=".62"
        strokeWidth="2.5"
        fill="none"
      />
      <path d={crease} stroke="#BC6655" strokeWidth="1.3" fill="none" opacity=".52" />
      <Cuff />
      {mode === "link" && (
        <g fill="none">
          {traces.map((trace, i) => {
            const dist = Math.abs(i - active);
            return (
              <g key={i}>
                <path d={trace} stroke="#FFF" opacity=".85" strokeWidth={dist < 2 ? 6 : 3} />
                <path
                  d={trace}
                  stroke={dist === 0 ? "#2966FA" : dist === 1 ? "#9361E8" : "#D47969"}
                  strokeWidth={dist < 2 ? 3.4 : 1.6}
                />
              </g>
            );
          })}
          {tips.map(([x, y], i) =>
            Math.abs(i - active) === 1 ? (
              <Target key={i} x={x} y={y} r={4.5} color="#9064E9" />
            ) : null,
          )}
          {tips[active] && <Target x={tips[active][0]} y={tips[active][1]} r={6} />}
        </g>
      )}
      {mode === "map" &&
        tips.map(([x, y], i) => {
          const st = fingerStatus?.[i] ?? "none",
            chosen = i === active;
          const endX = [29, 43, 60, 77, 94][i],
            endY = [95, 63, 60, 64, 73][i];
          return (
            <g
              key={i}
              className={onSelectFinger ? "iui-hand-hit" : undefined}
              role={onSelectFinger ? "button" : undefined}
              tabIndex={onSelectFinger ? 0 : undefined}
              aria-label={fingers[i] + "，" + stateNames[st]}
              aria-pressed={onSelectFinger ? chosen : undefined}
              onClick={onSelectFinger ? () => onSelectFinger(i) : undefined}
              onKeyDown={
                onSelectFinger
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectFinger(i);
                      }
                    }
                  : undefined
              }
            >
              <path
                d={`M${x} ${y}L${endX} ${endY}`}
                fill="none"
                stroke={colors[st]}
                opacity={chosen ? 0.66 : 0.27}
                strokeWidth="12"
              />
              <circle cx={x} cy={y} r="6.3" fill={colors[st]} stroke="#FFF" strokeWidth="1.7" />
              <path
                transform={`translate(${x} ${y})`}
                d={
                  st === "green"
                    ? "M-2.5 0L-1 2L2.7 -2"
                    : st === "red"
                      ? "M0 -2.5V.1M0 2.3v.1"
                      : st === "yellow"
                        ? "M-2 1L0 -1L2 1"
                        : "M-2 0H2"
                }
                fill="none"
                stroke="white"
                strokeWidth="1.45"
              />
              {chosen && (
                <circle cx={x} cy={y} r={10} fill="none" stroke="#2B56D2" strokeWidth="2" />
              )}
              <path d={`M${x} ${y}L${endX} ${endY}`} stroke="transparent" strokeWidth="22" />
            </g>
          );
        })}
    </g>
  );
}

export function Fist() {
  const paint = usePaint();
  return (
    <g stroke={edge} strokeWidth="1.5">
      <path
        d="M46 135Q47 120 38 110Q19 91 21 66L28 43Q48 22 96 42Q115 50 106 86Q103 103 92 113Q85 121 87 135Z"
        fill={paint("skin")}
      />
      <path d="M39 66L104 56Q107 91 89 98Q58 98 39 85Z" fill="#B25546" opacity=".5" stroke="none" />
      {[0, 1, 2, 3].map((i) => (
        <g
          key={i}
          transform={`translate(${24 + i * 21} ${[31, 26, 30, 39][i]}) rotate(${[-6, -2, 2, 6][i]})`}
        >
          <path d="M0 13Q0 1 10 1Q21 0 22 13L22 43Q22 59 10 57Q0 57 0 44Z" fill={paint("fold")} />
          <path d="M4 15Q3 5 11 5" stroke="#FFF4DA" fill="none" strokeWidth="2.7" />
          <path d="M4 30Q11 28 18 30M6 23L16 23" opacity=".54" fill="none" />
          <rect
            x="4.5"
            y="39"
            width="13"
            height="14"
            rx="5"
            fill="#FFE3CE"
            stroke="#E79382"
            strokeWidth=".9"
          />
        </g>
      ))}
      <path
        d="M30 100Q13 84 15 66Q16 59 21 54L46 41Q58 36 64 46Q70 58 56 63L39 71Q46 89 58 93"
        fill={paint("skin")}
      />
      <path d="M45 46L54 43Q62 42 62 52L55 57Q49 57 45 46" fill="#FFE5CD" stroke="#DF9076" />
      <path d="M28 61L32 68M52 117Q65 121 79 117" fill="none" opacity=".58" />
      <Cuff />
    </g>
  );
}

// Magnified fingertip pads, viewed from the side. The palm stays in a neutral pose.
export function Contact({ left }: { left: boolean }) {
  const paint = usePaint();
  const id = "pads-" + useId().replace(/[^a-z0-9_-]/gi, "");
  return (
    <g transform={`translate(232 56) scale(${left ? -1 : 1} 1)`}>
      <defs>
        <clipPath id={id}>
          <circle r="39" />
        </clipPath>
      </defs>
      <circle r="42" fill="#fff" stroke="#A3C0F7" strokeWidth="1.5" />
      <g clipPath={`url(#${id})`}>
        <circle r="39" fill="#EDF5FF" />
        {[0, 1].map((i) => (
          <g key={i} transform={i ? "rotate(180) scale(1.07 1.06)" : undefined}>
            <path
              d="M53 -15Q34 -13 17 -5Q7 0 0 0Q-14 0 -19 -7Q-24 -17 -12 -24Q4 -32 34 -39L53 -40Z"
              fill={paint("fold")}
              stroke={edge}
              strokeWidth="1.2"
            />
            <path
              d="M-16 -19Q-12 -25 5 -29L10 -21Q8 -15 -6 -13Q-14 -12 -16 -19Z"
              fill="#FFE5D5"
              stroke="#DD987E"
              strokeWidth="1"
            />
            <path d="M-12 -19Q-7 -23 3 -25" stroke="#FFF7EC" fill="none" strokeWidth="2" />
            <path d="M23 -12l-3 -10M26 -14l-2 -6" fill="none" stroke="#DE8B73" strokeWidth="1.2" />
          </g>
        ))}
        <path d="M-26 0h-6M-23 5l-5 4M26 0h6M23 -5l5 -4" stroke="#5077D8" strokeWidth="2.3" />
        <circle className="iui-ripple" r="10" fill="#4A7CF5" opacity=".18" />
        <path d="M-5 0Q0 1 5 0" stroke="#2D66ED" strokeWidth="3.2" fill="none" />
      </g>
    </g>
  );
}

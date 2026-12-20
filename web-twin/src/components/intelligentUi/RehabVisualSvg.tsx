import type { VisualId, VisualParams } from "./types";
import { useState } from "react";
import { Plate, Target, Arrow, Star, Label, usePaint } from "./Illustration";
import {
  OpenPalm,
  PlaceHand,
  Contact,
  tips,
  Fist,
  fingers,
  stateNames,
  type HandProps,
} from "./HandArt";
import { Rhythm, Pathway, Recovery, Water } from "./RoutineArt";

export function HandStatusMiniSvg(props: HandProps) {
  const { hand, activeFinger, fingerStatus, onSelectFinger } = props;
  const [picked, setPicked] = useState<number | null>(null);
  const sel = onSelectFinger ? activeFinger : (picked ?? activeFinger);
  const hi = sel != null && fingers[sel] != null ? sel : null;
  const side = hand === "left" ? "左手" : "右手";
  return (
    <div className="iui-hand-map-wrap">
      <Plate map interactive label={side + "五指状态，选择手指查看"}>
        <PlaceHand x={92} y={12} hand={hand}>
          <OpenPalm
            mode="map"
            {...props}
            activeFinger={sel}
            onSelectFinger={onSelectFinger ?? setPicked}
          />
        </PlaceHand>
        <g aria-live="polite">
          <Label x={233} y={63} size={20}>
            {hi == null ? side + "掌心" : fingers[hi]}
          </Label>
          <Label x={233} y={92} color="#365CC1">
            {hi == null ? "点选手指" : stateNames[fingerStatus?.[hi] ?? "none"]}
          </Label>
        </g>
        <g transform="translate(186 112)">
          {fingers.map((n, i) => (
            <rect
              key={n}
              x={i * 20}
              rx={4}
              width="14"
              height={i === hi ? 10 : 6}
              fill={i === hi ? "#2D64F8" : "#B6CCEF"}
            />
          ))}
        </g>
      </Plate>
      {fingerStatus?.some((s) => s !== "none") && (
        <div className="iui-hand-legend">
          {(["green", "yellow", "red"] as const).map((s) => (
            <span key={s}>
              <i className={"is-" + s} />
              {stateNames[s]}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function validAngle(v?: number | null) {
  return v != null && Number.isFinite(v) && v >= 0 && v <= 120 ? Math.round(v * 10) / 10 : null;
}

function Angle({ params: p }: { params: VisualParams }) {
  const paint = usePaint();
  const current = validAngle(p.currentDeg ?? p.maxFlexDeg),
    target = validAngle(p.targetDeg);
  // The scale follows the protocol range. It is not a joint pose or a clinical limit.
  const point = (value: number, r: number) => {
    const a = ((135 + value * 2.25) * Math.PI) / 180;
    return [84 + r * Math.cos(a), 85 + r * Math.sin(a)];
  };
  const arc = (v: number, r: number) =>
    `M${point(0, r).join(" ")} A${r} ${r} 0 ${v > 80 ? 1 : 0} 1 ${point(v, r).join(" ")}`;
  return (
    <>
      <ellipse cx="84" cy="146" rx="70" ry="14" fill={paint("shadow")} />
      <circle cx="84" cy="85" r="70" fill={paint("glass")} opacity=".4" />
      <circle cx="84" cy="85" r="67" fill="#FFF" stroke="#FFF" strokeWidth="2" />
      <path d={arc(120, 55)} stroke="#E4EDFD" strokeWidth="11" fill="none" />
      {current != null && current > 0 && (
        <path d={arc(current, 55)} stroke={paint("cuff")} strokeWidth="11" fill="none" />
      )}
      {Array.from({ length: 25 }, (_, i) => {
        const [x, y] = point(i * 5, 46),
          [u, v] = point(i * 5, i % 4 ? 44 : 41);
        return (
          <path
            key={i}
            d={`M${x} ${y}L${u} ${v}`}
            stroke={i % 4 ? "#C6D4ED" : "#7997C8"}
            strokeWidth={i % 4 ? 1.2 : 1.8}
          />
        );
      })}
      {target != null && (
        <g transform={`translate(${point(target, 67).join(" ")})`}>
          <path d="M0 -6L6 0L0 6L-6 0Z" stroke="white" strokeWidth="1.7" fill="#8845D6" />
        </g>
      )}
      {current != null && (
        <circle
          cx={point(current, 55)[0]}
          cy={point(current, 55)[1]}
          r="5.8"
          fill="#2B61EA"
          stroke="#FFF"
          strokeWidth="2.6"
        />
      )}
      <Label x={84} y={94} size={current == null ? 18 : current >= 100 ? 21 : 25} color="#204FD3">
        {current == null ? "暂无测量" : current + "°"}
      </Label>
      <Label x={84} y={120} size={13} color="#60779C">
        记录值
      </Label>
      <Label x={231} y={55} size={18}>
        {fingers[p.finger ?? 1]}
        {p.minOpenDeg != null ? "弯曲角度" : "活动度"}
      </Label>
      <path d="M183 73H279" stroke="#BCCFED" />
      <g transform="translate(188 97)">
        <path d="M0 -5L5 0L0 5L-5 0Z" fill="#8845D6" />
      </g>
      <Label x={238} y={102} size={15} color="#66409F">
        {target != null ? "目标 " + target + "°" : "未设目标"}
      </Label>
      {p.minOpenDeg != null && validAngle(p.minOpenDeg) != null && (
        <Label x={231} y={133} size={14} color="#45618E">
          伸展 {validAngle(p.minOpenDeg)}°
        </Label>
      )}
    </>
  );
}

function Support({ raised }: { raised: boolean }) {
  const paint = usePaint();
  return (
    <g>
      <ellipse cx="73" cy="114" rx="70" ry="10" fill={paint("shadow")} />
      <rect x="6" y="103" width="138" height="10" rx="5" fill="#A5B8DE" />
      <rect x="6" y="101" width="138" height="6" rx="3" fill="#FFF" />
      <g transform={raised ? "translate(0 -12) rotate(-11 9 90)" : ""}>
        <path d="M12 66L80 74L82 96Q27 103 12 101Z" fill={paint("skin")} stroke="#CD8066" />
        <g transform={raised ? "rotate(-21 77 85)" : ""}>
          <path
            d="M71 75Q86 73 94 72Q102 71 111 76L134 87Q140 90 137 95Q135 98 126 95Q127 101 119 99L100 94Q91 100 74 97"
            fill={paint("skin")}
            stroke="#CE785A"
            strokeWidth="1.2"
          />
          <path
            d="M87 84Q96 83 102 86L114 92Q116 98 110 99L99 95H89M127 95L112 88M121 90L124 86"
            fill={paint("side")}
            stroke="#D38064"
          />
        </g>
        <path d="M10 61Q28 63 46 67L44 102H10Z" fill={paint("cuff")} />
        <path d="M39 66L37 100M34 65L32 100" stroke="#A9CCFF" strokeWidth="2" />
      </g>
      {raised && (
        <path
          d="M99 95Q125 94 128 69M122 75L128 68L133 76"
          fill="none"
          stroke="#E36269"
          strokeWidth="2.7"
          strokeDasharray="5 4"
        />
      )}
      <circle
        cx="31"
        cy="31"
        r="13"
        fill={paint(raised ? "coral" : "lagoon")}
        stroke="#FFF"
        strokeWidth="2"
      />
      <path
        d={raised ? "M27 27L35 35M27 35L35 27" : "M25 31L30 36L38 27"}
        fill="none"
        stroke="#fff"
        strokeWidth="3"
      />
      <Label x={75} y={146} color={raised ? "#AB4152" : "#0A707E"}>
        {raised ? "悬空甩腕" : "前臂靠桌"}
      </Label>
    </g>
  );
}

function Camera({ params: p }: { params: VisualParams }) {
  const paint = usePaint();
  const note =
    p.issue === "lighting"
      ? "让光照到掌心"
      : p.issue === "occlusion"
        ? "掌心别被挡住"
        : "距离 30–40 cm";
  return (
    <>
      <ellipse cx="89" cy="158" rx="67" ry="10" fill={paint("shadow")} />
      <rect x="33" y="8" width="112" height="152" rx="21" fill="#435694" />
      <rect
        x="35"
        y="8"
        width="108"
        height="150"
        rx="19"
        stroke="#8094BC"
        strokeWidth="2"
        fill="#253865"
      />
      <rect x="40" y="13" width="98" height="140" rx="15" fill={paint("glass")} />
      <PlaceHand x={89} y={33} scale={0.65} hand={p.hand}>
        <OpenPalm />
      </PlaceHand>
      <path
        d="M49 44V29H64M114 29H129V44M49 125V140H64M114 140H129V125"
        stroke="#3273F3"
        strokeWidth="2.7"
        fill="none"
      />
      <rect x="75" y="16" width="28" height="6" rx="3" fill="#263C6C" />
      <circle cx="98" cy="19" r="1.7" fill="#81CFEF" />
      <g transform="translate(229 50)">
        {p.issue === "lighting" ? (
          <>
            <circle r="13" fill={paint("sun")} />
            {Array.from({ length: 8 }, (_, i) => (
              <path
                key={i}
                d="M0 -18V-23"
                transform={`rotate(${i * 45})`}
                stroke="#E8A136"
                strokeWidth="3"
              />
            ))}
          </>
        ) : (
          <>
            <circle r="19" fill={paint("lagoon")} stroke="white" strokeWidth="3" />
            <path d="M-8 0L-2 6L9 -6" fill="none" stroke="white" strokeWidth="4" />
          </>
        )}
      </g>
      <Label x={229} y={103} size={20}>
        整手入框
      </Label>
      <Label x={229} y={131} color="#335BC0">
        {note}
      </Label>
    </>
  );
}

function HandLesson({ id, params: p }: { id: VisualId; params: VisualParams }) {
  const paint = usePaint();
  const target = p.finger ?? (id === "neighbor_tendon_coupling" ? 3 : 1);
  switch (id) {
    case "hand_posture_compare":
      return (
        <>
          <g transform="translate(6 0)">
            <Support raised={false} />
          </g>
          <path d="M160 26V150" stroke="white" strokeWidth="2" />
          <g transform="translate(164 0)">
            <Support raised />
          </g>
        </>
      );
    case "extension_full_cycle":
      return (
        <>
          <ellipse cx="75" cy="130" rx="61" ry="9" fill={paint("shadow")} />
          <ellipse cx="246" cy="130" rx="61" ry="9" fill={paint("shadow")} />
          <PlaceHand x={70} y={10} scale={0.78} hand={p.hand}>
            <Fist />
          </PlaceHand>
          <PlaceHand x={242} y={10} scale={0.78} hand={p.hand}>
            <OpenPalm />
          </PlaceHand>
          <Arrow x={160} y={69} />
          <Arrow x={160} y={90} reverse />
          <Star x={298} y={48} r={7} color="#618FFC" />
          <Star x={198} y={33} r={4} color="#52BCD9" />
          <Label x={75} y={156}>
            轻握停稳
          </Label>
          <Label x={246} y={156}>
            五指舒展
          </Label>
        </>
      );
    case "pinch_o_ring":
      return (
        <>
          <PlaceHand x={83} y={11} hand={p.hand}>
            <OpenPalm />
            {[0, target || 1].map((i) => (
              <Target key={i} x={tips[i][0]} y={tips[i][1]} r={6.5} />
            ))}
          </PlaceHand>
          <Contact left={p.hand === "left"} />
          <Label x={232} y={128} size={18}>
            拇指与{fingers[target || 1]}
          </Label>
          <Label x={232} y={152} color="#3C60B8">
            指腹轻触
          </Label>
        </>
      );
    case "neighbor_tendon_coupling":
      return (
        <>
          <PlaceHand x={83} y={10} hand={p.hand}>
            <OpenPalm mode="link" activeFinger={target} />
          </PlaceHand>
          <Label x={230} y={46} size={19}>
            邻指联动
          </Label>
          <Target x={181} y={81} r={6} />
          <Label x={240} y={86}>
            {fingers[target]}主动
          </Label>
          <Target x={181} y={115} r={6} color="#9064E9" />
          <Label x={240} y={120}>
            邻指跟随
          </Label>
        </>
      );
    default:
      return null;
  }
}

const labels: Record<VisualId, string> = {
  finger_rom_arc: "手指弯曲角度",
  hand_posture_compare: "前臂靠桌与悬空甩腕对比",
  pinch_o_ring: "拇指与指腹轻触成 O 形",
  neighbor_tendon_coupling: "邻指联动示意",
  extension_full_cycle: "轻握与五指舒展",
  camera_framing_guide: "摄像头取景指引",
  warm_soak_thermometer: "温水试温示意",
  rehab_pathway_flow: "三阶段康复流程",
  daily_session_rhythm: "单次训练节奏示例",
  recovery_pacing_rhythm: "练习与休息交替",
  five_finger_hand_map: "五指状态",
};
export function RehabVisualSvg({
  visualId: id,
  params,
}: {
  visualId: VisualId;
  params?: VisualParams | null;
}) {
  const p = params ?? {};
  if (!Object.prototype.hasOwnProperty.call(labels, id)) return null;
  if (id === "five_finger_hand_map")
    return (
      <HandStatusMiniSvg hand={p.hand} activeFinger={p.finger} fingerStatus={p.fingerStatus} />
    );
  return (
    <Plate
      label={
        id === "pinch_o_ring"
          ? "拇指与" + fingers[p.finger || 1] + "对指"
          : id === "finger_rom_arc"
            ? fingers[p.finger ?? 1] +
              (p.minOpenDeg != null ? "弯曲角度，" : "活动度，") +
              (p.currentDeg ?? p.maxFlexDeg ?? "暂无测量") +
              (p.targetDeg != null ? "，目标 " + p.targetDeg + " 度" : "")
            : labels[id]
      }
      tone={
        id === "warm_soak_thermometer"
          ? "dawn"
          : id === "recovery_pacing_rhythm" || id === "camera_framing_guide"
            ? "mint"
            : "ice"
      }
    >
      {id === "finger_rom_arc" ? (
        <Angle params={p} />
      ) : id === "camera_framing_guide" ? (
        <Camera params={p} />
      ) : id === "warm_soak_thermometer" ? (
        <Water />
      ) : id === "rehab_pathway_flow" ? (
        <Pathway stage={p.stage} />
      ) : id === "daily_session_rhythm" ? (
        <Rhythm />
      ) : id === "recovery_pacing_rhythm" ? (
        <Recovery />
      ) : (
        <HandLesson id={id} params={p} />
      )}
    </Plate>
  );
}

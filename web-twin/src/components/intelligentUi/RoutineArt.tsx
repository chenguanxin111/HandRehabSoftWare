import { Label, Star, Target, usePaint } from "./Illustration";

export function Water() {
  const paint = usePaint();
  return (
    <>
      <ellipse cx="89" cy="146" rx="81" ry="15" fill={paint("shadow")} />
      <path
        d="M64 64C49 50 76 47 63 30M89 58C72 43 100 36 87 20M114 59C101 44 122 39 113 28"
        fill="none"
        stroke="#FFF"
        strokeWidth="5"
      />
      <path
        d="M16 84Q21 132 59 142Q88 149 116 141Q152 130 158 84Z"
        stroke="#86A6E3"
        fill={paint("glass")}
        strokeWidth="1.2"
      />
      <path d="M26 96Q31 119 59 132" fill="none" stroke="#FFF" opacity=".75" strokeWidth="4" />
      <ellipse
        cx="87"
        cy="84"
        rx="71"
        ry="21"
        fill={paint("lagoon")}
        stroke="#FFF"
        strokeWidth="5"
      />
      <g fill="none" stroke="white" strokeWidth="1.6" opacity=".85">
        <path d="M35 80Q48 74 60 77M44 88Q66 92 79 87M105 78Q120 74 134 82" />
        <ellipse cx="105" cy="89" rx="21" ry="4" />
      </g>
      <g transform="rotate(22 103 88)">
        <rect
          x="93"
          y="14"
          width="20"
          height="76"
          rx="10"
          fill="#FFFEF8"
          stroke="#D48D79"
          strokeWidth="1.4"
        />
        <rect x="99" y="23" width="5.5" height="55" rx="3" fill="#FFD3C5" />
        <path d="M102 45V80" stroke="#F46850" strokeWidth="5" />
        <circle cx="102" cy="79" r="6" fill="#F46850" />
        <path
          d="M107 28H110M107 36H110M107 44H110M107 52H110M107 60H110"
          stroke="#B46049"
          strokeWidth="1.5"
        />
      </g>
      <Star x={43} y={53} r={9} color="#FFB252" />
      <Label x={234} y={57} color="#984336" size={19}>
        先试水温
      </Label>
      <rect x="178" y="76" width="113" height="12" rx="6" fill={paint("sun")} />
      <Target x={232} y={82} r={6.5} color="#BE531F" />
      <Label x={234} y={121} color="#894036" size={16}>
        温热不烫
      </Label>
    </>
  );
}

function Leaf() {
  const paint = usePaint();
  return (
    <g strokeLinejoin="round">
      <path d="M-2 16Q-26 12 -21 -13Q2 -13 -2 16" fill={paint("lagoon")} stroke="#2597B9" />
      <path d="M-1 11Q-6 -17 19 -22Q27 4 -1 11" fill={paint("lagoon")} stroke="#1487A6" />
      <path d="M-1 19Q0 0 13 -13M-1 16L-15 -6" stroke="#FFF" strokeWidth="2.3" fill="none" />
    </g>
  );
}
function Aim() {
  const paint = usePaint();
  return (
    <g transform="translate(-2 1)">
      <circle r="21" fill={paint("cuff")} />
      <circle r="14" stroke="white" strokeWidth="4" fill="none" />
      <circle r="5" fill="white" />
      <path d="M1 0L19 -18" stroke="#302C9A" strokeWidth="3.8" />
      <path d="M13 -13V-21L21 -29L22 -22L29 -21L21 -13Z" fill={paint("sun")} />
    </g>
  );
}
function Pad() {
  const paint = usePaint();
  return (
    <g>
      <path
        d="M-25 7L-21 -7Q-19 -14 -13 -14H13Q19 -14 22 -6L26 9Q26 22 15 15L8 8H-8L-15 15Q-27 22 -25 7Z"
        fill={paint("lilac")}
        stroke="#6251BF"
        strokeWidth="1.4"
      />
      <path d="M-15 -3H-5M-10 -8V2" stroke="#FFF" strokeWidth="3.3" />
      <circle cx="9" cy="0" r="3.2" fill="#FFD87F" />
      <circle cx="15" cy="-6" r="2.8" fill="white" />
    </g>
  );
}
export function Pathway({ stage }: { stage?: number | null }) {
  const paint = usePaint();
  return (
    <>
      <path d="M55 80Q160 -16 265 80" fill="none" stroke="#FFF" strokeWidth="7" />
      <path
        d="M55 80Q160 -16 265 80"
        className="iui-trail"
        fill="none"
        stroke="#7190EE"
        strokeDasharray="3 7"
        strokeWidth="2.4"
      />
      {["热身唤醒", "专项跟练", "趣味巩固"].map((s, i) => {
        const y = i === 1 ? 54 : 80,
          active = stage === i + 1;
        return (
          <g key={s} transform={`translate(${56 + 104 * i} ${y})`}>
            <ellipse rx="44" ry="12" cy="34" fill={paint("shadow")} />
            {active && (
              <circle r="40" fill="none" stroke="#6284F8" strokeWidth="2" strokeDasharray="2 5" />
            )}
            <circle
              r="34"
              stroke={active ? "#476FE1" : "white"}
              strokeWidth={active ? 3 : 2}
              fill="white"
            />
            {i === 0 ? <Leaf /> : i === 1 ? <Aim /> : <Pad />}
            <Label x={0} y={61} color={active ? "#234FE0" : "#2F426B"} size={16}>
              {s}
            </Label>
          </g>
        );
      })}
      <Star x={246} y={26} color="#FEAF44" />
      <Star x={79} y={34} color="#8B7DF5" />
    </>
  );
}

export function Rhythm() {
  const paint = usePaint();
  return (
    <>
      <circle cx="84" cy="85" r="64" fill="white" opacity=".83" />
      <g transform="translate(84 85) rotate(-90)">
        {["lagoon", "cuff", "lilac"].map((tone, i) => (
          <circle
            key={tone}
            r="49"
            fill="none"
            stroke={paint(tone)}
            strokeWidth="17"
            strokeLinecap="butt"
            pathLength={100}
            strokeDasharray={i === 1 ? "58.5 41.5" : "18.5 81.5"}
            strokeDashoffset={-[0, 20, 80][i]}
          />
        ))}
        {Array.from({ length: 12 }, (_, i) => (
          <path
            key={i}
            d="M33 0H36"
            stroke="#829BC5"
            strokeWidth="1.8"
            transform={`rotate(${30 * i})`}
          />
        ))}
        <path d="M15 -12L0 0L25 9" stroke="#385193" strokeWidth="3" fill="none" />
        <circle r="4" fill="#4A7CF6" stroke="#FFF" strokeWidth="1.4" />
      </g>
      {["放松", "跟练", "收尾"].map((s, i) => (
        <g key={s} transform={`translate(180 ${34 + i * 36})`}>
          <circle r="6" fill={paint(["lagoon", "cuff", "lilac"][i])} />
          <Label x={35} y={5}>
            {s}
          </Label>
          <Label x={93} y={6} size={19} color="#2953B3">
            {i === 1 ? "60%" : "20%"}
          </Label>
        </g>
      ))}
      <Label x={226} y={146} color="#536A90" size={14}>
        时间分配示例
      </Label>
    </>
  );
}

export function Recovery() {
  const paint = usePaint();
  return (
    <>
      <circle cx="250" cy="53" r="25" fill={paint("sun")} />
      <path
        d="M12 110Q58 77 85 93L130 106Q166 121 199 94L229 75Q271 38 308 103V139H12Z"
        fill={paint("glass")}
        opacity=".8"
      />
      <path d="M10 120Q89 93 148 119T309 98V156H10Z" fill={paint("lagoon")} opacity=".21" />
      <path
        d="M10 112Q35 100 50 75C91 10 108 127 160 121S223 7 268 75Q290 112 310 100"
        fill="none"
        stroke="white"
        strokeWidth="9"
      />
      <path
        d="M10 112Q35 100 50 75C91 10 108 127 160 121S223 7 268 75Q290 112 310 100"
        fill="none"
        stroke={paint("cuff")}
        strokeWidth="3.2"
      />
      <Target x={60} y={64} />
      <Target x={160} y={121} color="#009C9C" />
      <Target x={258} y={63} />
      <g transform="translate(159 78) scale(.7)">
        <Leaf />
      </g>
      <Label x={60} y={36}>
        轻练
      </Label>
      <Label x={160} y={151} color="#135B71">
        放松休息
      </Label>
      <Label x={258} y={36}>
        再开始
      </Label>
    </>
  );
}

import { useEffect, useRef, type RefObject } from "react";

export type VoiceStageMode = "opening" | "listening" | "cancel" | "processing";

interface VoiceWaveStageProps {
  mode: VoiceStageMode;
  /** 声纹上方的一行操作提示，例如“松手发送，上滑取消”。 */
  hint: string;
  /** 实时音量（0~1），由原生 RMS 回调写入。 */
  levelRef: RefObject<number>;
}

const BAR_COUNT = 31;

/**
 * 录音舞台：自包含深蓝/警示红渐变面板（固定像素高度，不依赖 WebView 中易塌陷的 vh），
 * 保证纯白提示文字与 60fps 声纹条在任何机型和浅色页面上都清晰醒目。
 * 每帧直接写 DOM 样式，不触发 React 重渲染。
 */
export function VoiceWaveStage({ mode, hint, levelRef }: VoiceWaveStageProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const animated = mode === "listening" || mode === "cancel";

  useEffect(() => {
    if (!animated) return;
    const bars = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>("[data-bar]") ?? []
    );
    const phases = bars.map(
      (_, index) => index * 1.7 + Math.sin(index * 12.9898) * 6.28
    );
    let frame = 0;
    let time = 0;
    let level = 0;

    const tick = () => {
      time += 0.09;
      level += ((levelRef.current ?? 0) - level) * 0.25;
      bars.forEach((bar, index) => {
        const x = index / (BAR_COUNT - 1);
        const envelope = Math.sin(Math.PI * x);
        const wave = 0.5 + 0.5 * Math.sin(time * 2.2 + phases[index]);
        // 即使安静时也保持轻微呼吸基线，说话时随 RMS 显著起伏
        const idleBreath = 7 + envelope * 5 * (0.35 + 0.65 * wave);
        const voiceBoost = envelope * level * 26 * (0.25 + 0.75 * wave);
        const height = Math.min(36, idleBreath + voiceBoost);
        bar.style.height = `${height.toFixed(1)}px`;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [animated, levelRef]);

  return (
    <div ref={rootRef} className={`p5a-voice-stage is-${mode}`} role="status">
      <div className="p5a-voice-hint">{hint}</div>
      <div className="p5a-voice-wave" aria-hidden="true">
        {Array.from({ length: BAR_COUNT }, (_, index) => (
          <i key={index} data-bar="" />
        ))}
      </div>
    </div>
  );
}

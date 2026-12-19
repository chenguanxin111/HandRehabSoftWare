import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  computeGloveSequenceState,
  computeGloveTargetAngles,
  computeSingleFingerPreviewAngles,
  computeSingleFingerProgress,
  describeGloveMotionPhase,
  GLOVE_CYCLE_DURATION_SEC,
  GLOVE_PREVIEW_FINGERS,
  GLOVE_REPS_PER_FINGER,
  GLOVE_SEQUENCE_DURATION_SEC,
  GLOVE_TOTAL_REPS,
  GlovePreview,
} from "../../src/features/experience";

describe("G81 / C82 GlovePreview (HandRehab 2.0C)", () => {
  it("exposes strictly four fingers (index..pinky) and excludes thumb", () => {
    expect(GLOVE_PREVIEW_FINGERS).toEqual([1, 2, 3, 4]);
  });

  it("moves ONLY the selected finger (or all4) and keeps thumb strictly at 0", () => {
    for (const finger of GLOVE_PREVIEW_FINGERS) {
      for (const action of ["idle", "flex", "extend", "cycle"] as const) {
        for (const t of [0, 0.8, 1.7, 3.4, 5.5, 7.2]) {
          const angles = computeSingleFingerPreviewAngles(finger, action, t);
          expect(angles[0], `thumb finger=${finger} action=${action} t=${t}`).toEqual([0, 0, 0]);
          for (const other of GLOVE_PREVIEW_FINGERS) {
            if (other !== finger) {
              expect(
                angles[other],
                `other=${other} target=${finger} action=${action} t=${t}`
              ).toEqual([0, 0, 0]);
            }
          }
        }
      }
    }

    const all4 = computeGloveTargetAngles("all4", "cycle", 3.4);
    expect(all4[0]).toEqual([0, 0, 0]);
    for (const f of GLOVE_PREVIEW_FINGERS) {
      expect(all4[f][0]).toBeCloseTo(70, 1);
    }
  });

  it("uses slow stepped timing with explicit holds at flexion and extension", () => {
    expect(GLOVE_CYCLE_DURATION_SEC).toBeCloseTo(8.2, 2);

    expect(computeSingleFingerProgress("idle", 2.0)).toBe(0);

    // One-way flex (2.2s ease + hold at 1)
    expect(computeSingleFingerProgress("flex", 0)).toBe(0);
    expect(computeSingleFingerProgress("flex", 1.1)).toBeCloseTo(0.5, 2);
    expect(computeSingleFingerProgress("flex", 2.4)).toBe(1);
    expect(describeGloveMotionPhase("flex", 2.8).stageLabel).toBe("弯曲保持");

    // One-way extend (0.5s pre-hold at 1 + 2.2s ease to 0 + hold at 0)
    expect(computeSingleFingerProgress("extend", 0.2)).toBe(1);
    expect(computeSingleFingerProgress("extend", 1.6)).toBeCloseTo(0.5, 2);
    expect(computeSingleFingerProgress("extend", 3.0)).toBe(0);
    expect(describeGloveMotionPhase("extend", 3.2).stageLabel).toBe("伸展保持");

    // Full cycle holds
    expect(describeGloveMotionPhase("cycle", 0.3).stageLabel).toBe("准备就位");
    expect(describeGloveMotionPhase("cycle", 1.7).stageLabel).toBe("缓慢弯曲");
    expect(describeGloveMotionPhase("cycle", 3.5).progress).toBe(1);
    expect(describeGloveMotionPhase("cycle", 3.5).stageLabel).toBe("弯曲保持");
    expect(describeGloveMotionPhase("cycle", 5.5).stageLabel).toBe("缓慢伸展");
    expect(describeGloveMotionPhase("cycle", 7.4).progress).toBe(0);
    expect(describeGloveMotionPhase("cycle", 7.4).stageLabel).toBe("伸展保持");
  });

  it("sequences index -> middle -> ring -> pinky for 2 reps each (8 total) with thumb fixed at 0", () => {
    expect(GLOVE_REPS_PER_FINGER).toBe(2);
    expect(GLOVE_TOTAL_REPS).toBe(8);
    expect(GLOVE_SEQUENCE_DURATION_SEC).toBeCloseTo(65.6, 2);

    const expectedOrder = [1, 1, 2, 2, 3, 3, 4, 4] as const;
    for (let rep = 0; rep < GLOVE_TOTAL_REPS; rep += 1) {
      // Sample mid flexion hold of each rep
      const t = rep * GLOVE_CYCLE_DURATION_SEC + 3.5;
      const state = computeGloveSequenceState(t);
      expect(state.finished).toBe(false);
      expect(state.activeFinger).toBe(expectedOrder[rep]);
      expect(state.repInFinger).toBe(rep % 2);
      expect(state.totalRepsCompleted).toBe(rep);
      expect(state.progress).toBe(1);
      expect(state.stageLabel).toBe("弯曲保持");
      expect(state.angles15[0]).toEqual([0, 0, 0]);
      for (let f = 1; f <= 4; f += 1) {
        if (f === expectedOrder[rep]) {
          expect(state.angles15[f][0]).toBeCloseTo(70, 1);
          expect(state.fingerProgresses[f - 1]).toBe(1);
        } else {
          expect(state.angles15[f]).toEqual([0, 0, 0]);
          expect(state.fingerProgresses[f - 1]).toBe(0);
        }
      }
    }

    const done = computeGloveSequenceState(GLOVE_SEQUENCE_DURATION_SEC + 1);
    expect(done.finished).toBe(true);
    expect(done.totalRepsCompleted).toBe(8);
    expect(done.fingerRepCompleted).toBe(2);
    expect(done.stageLabel).toBe("本组完成");
    expect(done.fingerProgresses).toEqual([0, 0, 0, 0]);
    expect(done.angles15).toEqual([
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ]);
  });

  it("renders two-pane disconnected 2.0C preview with all4 + 4 fingers and no BLE/counting", () => {
    const html = renderToStaticMarkup(
      createElement(GlovePreview, {
        initialHand: "left",
        initialTarget: "all4",
        prefer2dFallback: true,
      })
    );
    expect(html).toContain("动作预览 · 未连接设备");
    expect(html).toContain("指导模型");
    expect(html).toContain("手套 2.0C");
    expect(html).toContain("拇指不参与");
    expect(html).toContain("四指");
    expect(html).toContain("食");
    expect(html).toContain("中");
    expect(html).toContain("无名");
    expect(html).toContain("小");
    expect(html).toContain("掌心");
    expect(html).toContain("手背");
    expect(html).toContain("斜视");
    expect(html).toContain("完整屈伸");
    expect(html).toContain("弯曲");
    expect(html).toContain("伸展");
    expect(html).toContain("停止预览");
    expect(html).not.toContain("已连接");
    expect(html).not.toContain("开始计数");
    expect(html).toContain("不连接蓝牙");
    expect(html).toContain("不计次");
    expect(html).toContain("不保存记录");
    expect(html).toContain("无张力/IMU 传感器数据");
  });
});

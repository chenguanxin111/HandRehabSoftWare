/**
 * P02 端侧三级本地语音路由层（零延迟、零网络依赖）：
 * - Level 0（最高优先级）：紧急安全拦截（疼痛/抽筋/麻木/头晕/停下）→ 立即暂停训练 + 安全安抚，跳过大模型；
 * - Level 1（次高优先级）：端侧快捷训练指令（兼容口语助词，如“切换为左手”“换成左手吧”“这一轮重来”）→ 立即执行，跳过大模型；
 * - Level 2（兜底）：开放式康复提问 → 交由云端 RAG 流式智能体结合实时手部数据回答。
 */

export type LocalVoiceCommand =
  | "reset"
  | "switch_left"
  | "switch_right"
  | "mode_extension"
  | "mode_pinch"
  | "ghost_on"
  | "ghost_off"
  | "flip_camera"
  | "toggle_pip"
  | "finish_report"
  | "resume_training"
  | "pause_companion";

export type VoiceRouteDecision =
  | {
      level: 0;
      kind: "emergency";
      reply: string;
      /** 预留给第 2 步预制 MP3 语音包的键名。 */
      clipId: "emergency_stop";
    }
  | {
      level: 1;
      kind: "command";
      command: LocalVoiceCommand;
      reply: string;
      clipId: string;
    }
  | {
      level: 2;
      kind: "cloud_qa";
      cleanedText: string;
    };

const EMERGENCY_RE =
  /手痛|好痛|很痛|刺痛|关节痛|有点痛|好疼|很疼|有点疼|疼死了|抽筋|痉挛|发麻|麻木|红肿|肿痛|头晕|发晕|恶心|受不了|不舒服|停一下|停下来|别练了|先停/;

const COMMAND_RULES: readonly {
  command: LocalVoiceCommand;
  pattern: RegExp;
  reply: string;
  clipId: string;
}[] = [
  {
    command: "resume_training",
    pattern: /继续训练|继续吧|继续练|好了继续|恢复训练|可以继续/,
    reply: "好的，我们继续按舒适的节奏练习。",
    clipId: "cmd_resume",
  },
  {
    command: "reset",
    pattern: /重新试试|这一轮重来|重来|重新开始|重新采集|再来一次|再来一遍|清零|重置|再测一次/,
    reply: "好的，已为您重置本轮计数，我们重新开始。",
    clipId: "cmd_reset",
  },
  {
    command: "switch_left",
    pattern: /(?:切换|换|切|改|转|练|测|用|做).{0,3}左手/,
    reply: "好的，已为您切换到左手。",
    clipId: "cmd_switch_left",
  },
  {
    command: "switch_right",
    pattern: /(?:切换|换|切|改|转|练|测|用|做).{0,3}右手/,
    reply: "好的，已为您切换到右手。",
    clipId: "cmd_switch_right",
  },
  {
    command: "mode_pinch",
    pattern: /(?:切换|换|切|改|练).{0,3}(?:拇指对指|对指|捏合)|对指模式/,
    reply: "好的，已为您切换到拇指对指练习。",
    clipId: "cmd_mode_pinch",
  },
  {
    command: "mode_extension",
    pattern: /(?:切换|换|切|改|练).{0,3}(?:五指伸展|伸展|握拳)|伸展模式/,
    reply: "好的，已为您切换到五指伸展练习。",
    clipId: "cmd_mode_extension",
  },
  {
    command: "ghost_on",
    pattern: /(?:打开|开启|显示|看).{0,3}(?:示范|幽灵手)/,
    reply: "已为您打开半透明示范手，跟着节奏来。",
    clipId: "cmd_ghost_on",
  },
  {
    command: "ghost_off",
    pattern: /(?:关掉|关闭|隐藏).{0,3}(?:示范|幽灵手)/,
    reply: "好的，已关闭示范手。",
    clipId: "cmd_ghost_off",
  },
  {
    command: "flip_camera",
    pattern: /(?:切换|换|切|转).{0,3}(?:摄像头|镜头)|前置摄像头|后置摄像头/,
    reply: "好的，已为您切换摄像头。",
    clipId: "cmd_flip_camera",
  },
  {
    command: "toggle_pip",
    pattern: /(?:关掉|关闭|隐藏|打开|显示).{0,3}(?:小窗|画中画)/,
    reply: "好的，已为您调整右上角画面小窗。",
    clipId: "cmd_toggle_pip",
  },
  {
    command: "finish_report",
    pattern: /结束训练|完成训练|查看报告|生成报告|看报告/,
    reply: "好的，马上为您整理本次五维康复报告。",
    clipId: "cmd_finish_report",
  },
  {
    command: "pause_companion",
    pattern: /暂停陪伴|关闭陪伴|先别说话|安静一下|关闭语音/,
    reply: "好的，实时陪伴已暂停，需要时再点开启。",
    clipId: "cmd_pause_companion",
  },
];

/** 对 ASR 识别出的一句话执行三级本地路由判定。 */
export function routeVoiceUtterance(rawText: string): VoiceRouteDecision {
  const cleaned = rawText.trim();

  // Level 0：紧急安全拦截（最高优先级，绝不等待大模型）
  if (EMERGENCY_RE.test(cleaned)) {
    return {
      level: 0,
      kind: "emergency",
      reply: "感觉到不舒服请马上停下来，把手自然放平休息，安全第一。",
      clipId: "emergency_stop",
    };
  }

  // Level 1：端侧快捷指令（跳过大模型，0ms 本地执行）
  // 排除明显是开放提问的长疑问句（如“为什么我重来还是伸不直？”）
  const looksLikeOpenQuestion =
    cleaned.length > 14 && /为什么|怎么回事|原因|怎么办|怎么练/.test(cleaned);
  if (!looksLikeOpenQuestion) {
    for (const rule of COMMAND_RULES) {
      if (rule.pattern.test(cleaned)) {
        return {
          level: 1,
          kind: "command",
          command: rule.command,
          reply: rule.reply,
          clipId: rule.clipId,
        };
      }
    }
  }

  // Level 2：开放式康复问答 → 交由云端大模型结合实时手部数据解答
  return {
    level: 2,
    kind: "cloud_qa",
    cleanedText: cleaned,
  };
}

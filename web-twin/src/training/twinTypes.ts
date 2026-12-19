/** P02 数字孪生训练模式（属于数字孪生训练，非游戏）。 */
export type TwinMode = "extension" | "pinch" | "single_finger";

export const TWIN_MODE_LABELS: Record<TwinMode, string> = {
  extension: "五指伸展",
  pinch: "拇指对指",
  single_finger: "单指屈伸",
};

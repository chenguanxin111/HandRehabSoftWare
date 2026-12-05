/** P02 数字孪生训练的两种模式（属于数字孪生训练，非游戏）。 */
export type TwinMode = "extension" | "pinch";

export const TWIN_MODE_LABELS: Record<TwinMode, string> = {
  extension: "五指伸展",
  pinch: "拇指对指",
};

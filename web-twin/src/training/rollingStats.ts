/**
 * 滚动时间窗统计：保留最近 windowMs 内的样本，支持分位数与行程（分位差）。
 * 用于 P02 手指状态徽章与评估模式的各指屈伸行程估计。
 */
export class RollingSeries {
  private readonly values: number[] = [];
  private readonly stamps: number[] = [];

  constructor(private readonly windowMs: number) {}

  get length(): number {
    return this.values.length;
  }

  get isEmpty(): boolean {
    return this.values.length === 0;
  }

  clear(): void {
    this.values.length = 0;
    this.stamps.length = 0;
  }

  push(value: number, tsMs: number): void {
    this.values.push(value);
    this.stamps.push(tsMs);
    while (
      this.stamps.length > 1 &&
      tsMs - this.stamps[0] > this.windowMs
    ) {
      this.values.shift();
      this.stamps.shift();
    }
  }

  /** 分位数（q ∈ [0,1]）；窗口为空返回 null。窗口需覆盖满一定时长才算有效。 */
  quantile(q: number, minSpanMs = 0): number | null {
    if (this.values.length === 0) return null;
    if (
      minSpanMs > 0 &&
      this.stamps[this.stamps.length - 1] - this.stamps[0] < minSpanMs
    ) {
      return null;
    }
    const sorted = [...this.values].sort((a, b) => a - b);
    const position = Math.min(sorted.length - 1, Math.max(0, q * (sorted.length - 1)));
    const low = Math.floor(position);
    const high = Math.ceil(position);
    return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
  }

  /** 有效行程：高分位减低分位，抑制瞬时极值。 */
  span(minSpanMs = 0, qHigh = 0.95, qLow = 0.05): number | null {
    const high = this.quantile(qHigh, minSpanMs);
    const low = this.quantile(qLow, minSpanMs);
    if (high === null || low === null) return null;
    return Math.max(0, high - low);
  }
}

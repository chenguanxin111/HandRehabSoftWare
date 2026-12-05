/**
 * 网页侧统一日志。宿主 Android WebView 会把控制台输出转发到 logcat（tag: TwinWeb），
 * 因此在真机上也能直接看到网页内部的运行轨迹。
 */

const PREFIX = "[Twin]";

type LogArgs = readonly unknown[];

function format(args: LogArgs): string {
  return args
    .map((arg) => {
      if (typeof arg === "string") return arg;
      if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
      try {
        return JSON.stringify(arg);
      } catch {
        return String(arg);
      }
    })
    .join(" ");
}

export const webLog = {
  debug(...args: LogArgs): void {
    console.debug(PREFIX, format(args));
  },
  info(...args: LogArgs): void {
    console.info(PREFIX, format(args));
  },
  warn(...args: LogArgs): void {
    console.warn(PREFIX, format(args));
  },
  error(...args: LogArgs): void {
    console.error(PREFIX, format(args));
  },
};

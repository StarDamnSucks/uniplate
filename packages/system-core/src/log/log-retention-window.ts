/**
 * @file 日志保留调度窗口计算
 *
 * 每日归档任务固定在配置时区的 03:00 触发。窗口以「应触发那天的本地日期」
 * 标识（YYYY-MM-DD），用于持久化最近成功窗口、判断启动时是否错过以及
 * 多实例抢占同一窗口。只依赖 Intl，不引入额外日期库。
 */

/** 每日归档的本地小时（与调度表达式的 03:00 保持一致） */
export const LOG_RETENTION_SCHEDULE_HOUR = 3;

/** 本地日期时间字段 */
interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** 两位补零 */
function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * 读取指定时刻在某个时区的本地日期时间字段
 *
 * @param date - 时刻
 * @param timeZone - IANA 时区名
 */
function getLocalParts(date: Date, timeZone: string): LocalDateTimeParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts: Record<string, number> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") {
      parts[part.type] = Number(part.value);
    }
  }
  return {
    year: parts["year"] ?? 1970,
    month: parts["month"] ?? 1,
    day: parts["day"] ?? 1,
    hour: parts["hour"] ?? 0,
    minute: parts["minute"] ?? 0,
    second: parts["second"] ?? 0,
  };
}

/**
 * 计算截至给定时刻最近一个已经到期的调度窗口
 *
 * 例如配置时区为 Asia/Shanghai：
 * - 12-21 12:00 时最近到期窗口为 12-21（当天 03:00 已过）；
 * - 12-22 02:59 时最近到期窗口仍为 12-21（12-22 03:00 尚未到）。
 *
 * @param now - 当前时刻
 * @param timeZone - 定时任务配置的 IANA 时区
 * @param hour - 每日触发的小时（默认 3，与调度表达式一致）
 * @returns 窗口标识 YYYY-MM-DD
 */
export function latestDueRetentionWindow(
  now: Date,
  timeZone: string,
  hour: number = LOG_RETENTION_SCHEDULE_HOUR,
): string {
  const local = getLocalParts(now, timeZone);
  // 03:00:00 整点即视为当天窗口已到期
  const dueToday =
    local.hour > hour ||
    (local.hour === hour && local.minute >= 0 && local.second >= 0);
  if (dueToday) {
    return `${local.year}-${pad2(local.month)}-${pad2(local.day)}`;
  }

  // 当天 03:00 尚未到：窗口日期回退到本地日历的前一天
  const previous = new Date(
    Date.UTC(local.year, local.month - 1, local.day) - 24 * 60 * 60 * 1000,
  );
  return `${previous.getUTCFullYear()}-${pad2(previous.getUTCMonth() + 1)}-${pad2(
    previous.getUTCDate(),
  )}`;
}

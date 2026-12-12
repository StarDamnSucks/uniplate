import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * 格式化日期时间为中文格式
 * @param dateStr - ISO 日期字符串
 */
export function formatDateTime(dateStr: string): string {
  if (!dateStr) return "-";
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return dateStr;
  return DATE_TIME_FORMATTER.format(date);
}

/**
 * 返回本地时区的今天日期（YYYY-MM-DD），用于日期输入框的 max 约束
 */
export function getTodayDateString(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * 从字符串中提取首字母缩写
 * @param str - 输入字符串
 * @param maxLength - 最大单词数，默认 2
 */
export const getInitials = (str: string, maxLength = 2): string => {
  if (typeof str !== "string" || !str.trim()) return "?";

  return (
    str
      .trim()
      .split(/\s+/)
      .slice(0, maxLength)
      .map((word) => word[0]?.toUpperCase())
      .filter(Boolean)
      .join("") || "?"
  );
};

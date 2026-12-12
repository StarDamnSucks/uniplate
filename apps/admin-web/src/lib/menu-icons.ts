/**
 * 菜单图标映射
 *
 * 将后端 metaInfo 中的图标字符串映射到 lucide-react 图标组件。
 * 后端图标格式为 "prefix:name"（如 "ep:management", "fa:server"），
 * 来源于 Element Plus / Font Awesome 图标集。
 *
 * 映射不到的图标使用 Settings 作为默认 fallback。
 */

import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Banknote,
  Bell,
  BookOpen,
  Calendar,
  ChartBar,
  CheckSquare,
  ClipboardList,
  Database,
  FileText,
  FileX,
  Fingerprint,
  GitBranch,
  LayoutDashboard,
  Link,
  Lock,
  Mail,
  Menu,
  MessageSquare,
  Monitor,
  Server,
  Settings,
  Shield,
  User,
  Users,
  Wrench,
} from "lucide-react";

/**
 * 图标映射表
 * 注意：索引签名为 [key: string]，后端传入未匹配的图标字符串时
 * 会在 getMenuIcon 中安全地返回 fallback 值（默认 Settings）。
 */
const iconMap: Record<string, LucideIcon | undefined> = {
  // Element Plus (ep:*) 映射
  "ep:management": Shield,
  "ep:user-filled": Users,
  "ep:user": User,
  "ep:user-filled-o": User,
  "ep:menu": Menu,
  "ep:setting": Settings,
  "ep:postcard": ClipboardList,
  "ep:notification": Bell,
  "ep:document": FileText,
  "ep:document-remove": FileX,
  "ep:monitor": Monitor,
  "ep:tools": Wrench,
  "ep:link": Link,
  "ep:reading": BookOpen,
  "ep:data-board": Activity,
  "ep:data-analysis": ChartBar,
  "ep:coin": Banknote,
  "ep:calendar": Calendar,
  "ep:chat-line-square": MessageSquare,
  "ep:chat-dot-square": MessageSquare,
  "ep:edit-pen": FileText,
  "ep:lock": Lock,
  "ep:unlock": Lock,

  // Font Awesome (fa:*, fa-solid:*) 映射
  "fa:database": Database,
  "fa:server": Server,
  "fa-solid:code-branch": GitBranch,
  "fa-solid:users": Users,
  "fa:users": Users,
  "fa:user": User,
  "fa-solid:user": User,
  "fa:calendar": Calendar,
  "fa-solid:server": Server,
  "fa:cog": Settings,
  "fa:gear": Settings,
  "fa:bell": Bell,
  "fa:envelope": Mail,
  "fa:file-text": FileText,
  "fa-solid:file-text": FileText,
  "fa:shield": Shield,
  "fa-solid:shield": Shield,
  "fa:check-square": CheckSquare,
  "fa-solid:check-square": CheckSquare,
  "fa:flag": Fingerprint,

  // 纯名称映射（部分图标不带前缀）
  dashboard: LayoutDashboard,
  user: Users,
  settings: Settings,
  menu: Menu,
  database: Database,
  server: Server,
  notification: Bell,
  document: FileText,
  lock: Lock,
  calendar: Calendar,
  "chart-bar": ChartBar,
};

/**
 * 可用图标选项列表 — 用于菜单图标选择器
 *
 * 每个选项包含 { label, value, icon }，
 * value 为图标映射键（如 "ep:user-filled"），在 metaInfo 中以 JSON 格式存储。
 */
export interface IconOption {
  label: string;
  value: string;
  icon: LucideIcon;
}

export const ICON_OPTIONS: IconOption[] = [
  { label: "仪表盘", value: "ep:data-board", icon: Activity },
  { label: "用户", value: "ep:user", icon: User },
  { label: "用户组", value: "ep:user-filled", icon: Users },
  { label: "安全/盾牌", value: "ep:management", icon: Shield },
  { label: "菜单", value: "ep:menu", icon: Menu },
  { label: "设置", value: "ep:setting", icon: Settings },
  { label: "通知", value: "ep:notification", icon: Bell },
  { label: "文档", value: "ep:document", icon: FileText },
  { label: "监控", value: "ep:monitor", icon: Monitor },
  { label: "工具", value: "ep:tools", icon: Wrench },
  { label: "链接", value: "ep:link", icon: Link },
  { label: "阅读", value: "ep:reading", icon: BookOpen },
  { label: "数据分析", value: "ep:data-analysis", icon: ChartBar },
  { label: "日历", value: "ep:calendar", icon: Calendar },
  { label: "消息", value: "ep:chat-line-square", icon: MessageSquare },
  { label: "锁定", value: "ep:lock", icon: Lock },
  { label: "数据库", value: "fa:database", icon: Database },
  { label: "服务器", value: "fa:server", icon: Server },
  { label: "邮件", value: "fa:envelope", icon: Mail },
  { label: "代码分支", value: "fa-solid:code-branch", icon: GitBranch },
  { label: "购物袋", value: "ep:coin", icon: Banknote },
  { label: "对勾", value: "ep:edit-pen", icon: FileText },
  { label: "代码", value: "ep:postcard", icon: ClipboardList },
  { label: "布局", value: "dashboard", icon: LayoutDashboard },
];

/**
 * 根据图标 value 查找对应的 IconOption
 */
export function findIconOption(value: string): IconOption | undefined {
  return ICON_OPTIONS.find((opt) => opt.value === value);
}

/** 仅读取对象自有属性，避免 constructor/__proto__ 等原型键被当成图标 */
function lookupIcon(key: string): LucideIcon | undefined {
  return Object.hasOwn(iconMap, key) ? iconMap[key] : undefined;
}

/**
 * 根据后端图标字符串获取对应的 lucide-react 图标组件
 *
 * @param iconStr - 后端 metaInfo 中的图标字符串（如 "ep:user-filled"）
 * @param fallback - 找不到映射时的默认图标
 * @returns lucide-react 图标组件
 */
export function getMenuIcon(
  iconStr?: string | null,
  fallback: LucideIcon = Settings,
): LucideIcon {
  if (!iconStr) return fallback;

  // 尝试精确匹配
  const exact = lookupIcon(iconStr);
  if (exact) return exact;

  // 尝试只匹配名称部分（去掉前缀）
  const namePart = iconStr.includes(":") ? iconStr.split(":")[1] : iconStr;
  const nameMatch = namePart ? lookupIcon(namePart) : undefined;
  if (nameMatch) return nameMatch;

  // 尝试匹配前缀
  const prefix = iconStr.includes(":") ? iconStr.split(":")[0] : "";
  const prefixMatch = prefix ? lookupIcon(prefix) : undefined;
  if (prefixMatch) return prefixMatch;

  return fallback;
}

/**
 * @file 主题切换按钮
 *
 * 登录页与后台布局共用，避免各自维护一份循环逻辑与图标。
 */
import { Monitor, Moon, Sun } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useThemeCycle } from "@/hooks/use-theme-cycle";

export function ThemeToggle({ className }: { className?: string }) {
  const { cycleTheme, label } = useThemeCycle();

  return (
    <Button
      variant="outline"
      size="icon"
      className={className}
      onClick={cycleTheme}
      aria-label={`当前主题：${label}。点击切换`}
    >
      <Monitor className="hidden [html[data-theme-mode=system]_&]:block" />
      <Sun className="hidden dark:block [html[data-theme-mode=system]_&]:hidden" />
      <Moon className="block dark:hidden [html[data-theme-mode=system]_&]:hidden" />
    </Button>
  );
}

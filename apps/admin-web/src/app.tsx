import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { PreferencesStoreProvider } from "@/stores/preferences/preferences-provider";
import { AuthProvider } from "@/stores/auth/auth-provider";
import { PREFERENCE_DEFAULTS } from "@/lib/preferences/preferences-config";
import { THEME_MODE_VALUES } from "@/lib/preferences/theme";
import type { ThemeMode } from "@/lib/preferences/theme";
import { getClientCookie } from "@/lib/cookie.client";
import { MenusProvider } from "@/hooks/use-menus";
import { AppRoutes } from "./routes";

function readThemeMode(): ThemeMode {
  const value = getClientCookie("theme_mode");
  return value && (THEME_MODE_VALUES as readonly string[]).includes(value)
    ? (value as ThemeMode)
    : PREFERENCE_DEFAULTS.theme_mode;
}

/**
 * 根组件 - 包裹全局 Providers 和路由
 */
export function App() {
  return (
    <TooltipProvider>
      <PreferencesStoreProvider themeMode={readThemeMode()}>
        <AuthProvider>
          {/* 菜单树在拿到 Access Token 后立即预取，与 /auth/me 并行 */}
          <MenusProvider>
            <AppRoutes />
          </MenusProvider>
          <Toaster />
        </AuthProvider>
      </PreferencesStoreProvider>
    </TooltipProvider>
  );
}

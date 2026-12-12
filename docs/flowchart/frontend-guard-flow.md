# 前端路由守卫流程

## AuthGuard + 懒加载 + 错误边界

```mermaid
flowchart TD
    %% 应用启动
    BOOT[应用启动 main.tsx] --> BROWSER[BrowserRouter]
    BROWSER --> APP[App 组件]
    APP --> PROVIDERS[TooltipProvider → PreferencesProvider → AuthProvider]
    PROVIDERS --> ROUTES[AppRoutes]

    %% 路由匹配
    ROUTES --> MATCH{路由匹配}
    MATCH -->|/auth/*| AUTH_LAYOUT[AuthLayout<br/>品牌面板 + 主题切换]
    MATCH -->|/dashboard/*| GUARD[AuthGuard]
    MATCH -->|其他| REDIRECT[重定向 /dashboard/default]

    %% AuthGuard 流程
    GUARD --> CHECK_READY{isReady?}
    CHECK_READY -->|false| TIMEOUT_CHECK{超时 15s?}
    TIMEOUT_CHECK -->|未超时| SPINNER[显示 Spinner]
    SPINNER --> WAIT[等待 restoreSession]
    WAIT --> CHECK_READY
    TIMEOUT_CHECK -->|超时| TO_LOGIN[跳转 /auth/login]

    CHECK_READY -->|true| CHECK_AUTH{有 token 且有 user?}
    CHECK_AUTH -->|否| TO_LOGIN
    CHECK_AUTH -->|是| DASHBOARD[DashboardLayout<br/>侧边栏 + 主内容区]

    %% 懒加载
    DASHBOARD --> LAZY[LazyLoad]
    LAZY --> ERROR_BOUNDARY[ErrorBoundary]
    ERROR_BOUNDARY --> SUSPENSE[Suspense + Spinner]
    SUSPENSE --> PAGE[页面组件]

    %% 错误边界
    ERROR_BOUNDARY -->|渲染异常| ERROR_UI[错误 UI<br/>重试 / 返回首页]

    %% 侧边栏
    DASHBOARD --> SIDEBAR[AppSidebar]
    SIDEBAR --> NAV_ITEMS[sidebarItems 导航菜单]
    SIDEBAR --> USER_INFO[NavUser 用户信息]
    USER_INFO --> LOGOUT[登出按钮]
```

## 测试用例映射

| 测试文件 | 覆盖场景 |
|----------|---------|
| `auth-guard.test.tsx` | isReady/loading/超时/未登录跳转/已登录渲染 |
| `error-boundary.tsx` | 捕获渲染异常（无独立测试） |
| `auth.spec.ts` (Playwright) | 未登录访问受保护页面跳转 |

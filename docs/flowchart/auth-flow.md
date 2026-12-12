# 认证流程

## 登录 → Token 刷新 → 登出 全流程

```mermaid
flowchart TD
    START([用户访问系统]) --> CHECK_READY{AuthGuard<br/>isReady?}

    CHECK_READY -->|false| SPINNER[显示 Loading Spinner]
    SPINNER --> RESTORE[AuthProvider.restoreSession]
    RESTORE --> REFRESH{尝试 Refresh Token<br/>POST /auth/refresh}

    REFRESH -->|成功| SET_TOKEN[setAccessToken]
    REFRESH -->|失败/超时| CLEAR[clearAuth]

    SET_TOKEN --> GET_ME[getCurrentUser<br/>GET /auth/me]
    GET_ME -->|成功| SET_USER[setUser → isReady=true]
    GET_ME -->|失败| CLEAR

    CLEAR --> REDIRECT_LOGIN[跳转 /auth/login]

    CHECK_READY -->|true + 有 token| RENDER[渲染子组件]
    CHECK_READY -->|true + 无 token| REDIRECT_LOGIN

    %% 登录表单
    REDIRECT_LOGIN --> LOGIN_FORM[LoginForm]
    LOGIN_FORM --> VALIDATE{Zod 校验}
    VALIDATE -->|失败| SHOW_ERROR[显示校验错误]
    VALIDATE -->|通过| API_LOGIN[POST /auth/login]

    API_LOGIN -->|成功| SAVE_TOKEN[setAccessToken]
    SAVE_TOKEN --> API_ME[GET /auth/me]
    API_ME -->|成功| SET_USER2[setUser] --> NAVIGATE[跳转 /dashboard/default]
    API_ME -->|失败| CLEAR_TOKEN[清除 token + 提示]

    API_LOGIN -->|401| TOAST_ERR[toast.error 错误信息]

    %% Token 刷新（401 拦截器）
    RENDER --> API_CALL[业务 API 请求]
    API_CALL -->|401| IS_RETRY{已重试?}
    IS_RETRY -->|是| REDIRECT_LOGIN
    IS_RETRY -->|否| IS_REFRESHING{正在刷新?}
    IS_REFRESHING -->|是| QUEUE[加入队列等待]
    IS_REFRESHING -->|否| DO_REFRESH[POST /auth/refresh]

    DO_REFRESH -->|成功| UPDATE_TOKEN[accessTokenSetter] --> PROCESS_QUEUE[处理队列] --> RETRY[重试原请求]
    DO_REFRESH -->|失败| REDIRECT_LOGIN

    %% 登出
    RENDER --> LOGOUT_CLICK[点击登出]
    LOGOUT_CLICK --> API_LOGOUT[POST /auth/logout]
    API_LOGOUT --> CLEAR_AUTH[clearAuth] --> REDIRECT_LOGIN
```

## 测试用例映射

| 测试文件 | 覆盖场景 |
|----------|---------|
| `auth.service.test.ts` | login(9), refresh(8), logout(5), getCurrentUser(4) |
| `controller/auth.controller-spec.ts` | POST /auth/login, /auth/refresh, /auth/logout |
| `login-form.test.tsx` | 表单校验、登录成功、错误提示 |
| `auth-guard.test.tsx` | isReady/loading/超时/未登录跳转 |
| `auth.spec.ts` (Playwright) | 登录成功跳转、错误密码、未登录拦截 |

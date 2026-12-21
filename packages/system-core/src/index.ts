/**
 * @file system-core 公共出口
 *
 * 只导出包外真正需要的「可注入面」与 HTTP 契约：
 * - 模块、Provider、Guard 与装饰器（Nest 装配和全局守卫用）
 * - controller 直接引用的 DTO，以及 Cookie/数据权限等响应辅助函数
 *
 * 领域内部实现（token 轮换、安全策略、缓存服务、JWT 配置、IP/UA 解析等）
 * 留在 `src/<domain>/` 内，包内用相对路径导入。新增导出前先确认包外有
 * 使用点，否则桶文件会重新膨胀成「什么都导出」。
 */

// ── 装配入口 ──
export { SystemModule } from "./system.module";
export { AuthModule } from "./auth/auth.module";
export { SysUserModule } from "./user/sys-user.module";
export { SysRoleModule } from "./role/sys-role.module";
export { SysMenuModule } from "./menu/sys-menu.module";
export { SysDeptModule } from "./dept/sys-dept.module";
export { SysLogModule } from "./log/sys-log.module";
export { SysFeatureFlagModule } from "./feature-flag/sys-feature-flag.module";

// ── 全局守卫与权限装饰器 ──
export { buildCoreGuardProviders } from "./guards";
export { JwtAuthGuard } from "./auth/jwt-auth.guard";
export { MustChangePasswordGuard } from "./auth/must-change-password.guard";
export { PermissionsGuard } from "./rbac/permissions.guard";
export { Public } from "./auth/public.decorator";
export { RequirePermissions } from "./rbac/require-permissions.decorator";
export { RequireAnyPermissions } from "./rbac/require-any-permissions.decorator";

// ── 可注入 Service / Provider ──
export { AuthService } from "./auth/auth.service";
export { AuthHttpService } from "./auth/auth-http.service";
export { ThrottlerIdentityService } from "./auth/throttler-identity.service";
export type { ThrottleTrackerRequest } from "./auth/throttler-identity.service";
export { SysUserService } from "./user/sys-user.service";
export { SysRoleService } from "./role/sys-role.service";
export { SysMenuService } from "./menu/sys-menu.service";
export { SysDeptService } from "./dept/sys-dept.service";
export { SysLogService } from "./log/sys-log.service";
export { SysFeatureFlagService } from "./feature-flag/sys-feature-flag.service";
export type { FeatureFlagUser } from "./feature-flag/sys-feature-flag.service";
export {
  evaluateFeatureFlag,
  featureFlagBucket,
} from "./feature-flag/feature-flag-evaluator";
export type {
  FeatureFlagContext,
  FeatureFlagSnapshot,
} from "./feature-flag/feature-flag-evaluator";
export { LogRetentionService } from "./log/log-retention.service";
export { LogCleanupTaskService } from "./log/log-cleanup-task.service";
export { PrismaOperationLogWriter } from "./log/operation-log-writer.service";
export {
  LOGIN_LOG_STATS,
  LoginLogWriter,
} from "./log/login-log-writer.service";
export {
  GEO_LOOKUP_STATS,
  notifyGeoLookup,
  registerGeoLookupObserver,
} from "./log/ip-location";
export type {
  GeoLookupObserver,
  GeoLookupOutcome,
  GeoLookupStats,
} from "./log/ip-location";
export { RBAC_CACHE_STATS } from "./rbac/rbac-cache.service";
export {
  LOG_ARCHIVE_CONFLICT_METRIC,
  LOG_ARCHIVE_CONFLICT_METRIC_TTL_SECONDS,
  LOG_ARCHIVE_STATS,
} from "./log/log-retention.metrics";
export type { LogArchiveStats } from "./log/log-retention.metrics";

// ── 响应辅助 ──
export { setAuthCookies, clearAuthCookies } from "./auth/set-auth-cookies";
export type {
  HttpCookieOptions,
  HttpHeaders,
  HttpRequestLike,
  HttpResponseLike,
  SecureRequest,
} from "./auth/http-context";
export { buildDataScopeFilter } from "./rbac/data-scope";

// ── HTTP 契约 DTO（controller 直接引用） ──
export { AccountDataExportDto } from "./auth/dto/account-data-export.dto";
export {
  CurrentUserResponseDto,
  LoginResponseDto,
} from "./auth/dto/auth-response.dto";
export { ChangePasswordDto } from "./auth/dto/change-password.dto";
export { DeleteAccountDto } from "./auth/dto/delete-account.dto";
export { LoginDto } from "./auth/dto/login.dto";
export {
  UnlockAccountDto,
  UnlockAccountResponseDto,
} from "./auth/dto/unlock-account.dto";
export { CreateUserDto } from "./user/dto/create-user.dto";
export { UpdateUserDto } from "./user/dto/update-user.dto";
export { ResetUserPasswordDto } from "./user/dto/reset-user-password.dto";
export { ListUserDto } from "./user/dto/list-user.dto";
export { BatchRemoveUserDto } from "./user/dto/batch-remove-user.dto";
export { BatchUpdateUserStatusDto } from "./user/dto/batch-update-user-status.dto";
export {
  UserBaseResponseDto,
  UserListResponseDto,
  UserListItemResponseDto,
  UserDetailResponseDto,
} from "./user/dto/user-response.dto";
export { CreateRoleDto } from "./role/dto/create-role.dto";
export { UpdateRoleDto } from "./role/dto/update-role.dto";
export { ListRoleDto } from "./role/dto/list-role.dto";
export { AssignMenusDto } from "./role/dto/assign-menus.dto";
export { AssignDeptsDto } from "./role/dto/assign-depts.dto";
export {
  RoleListResponseDto,
  RoleOptionDto,
  RoleResponseDto,
} from "./role/dto/role-response.dto";
export { MenuTreeQueryDto } from "./menu/dto/menu-tree-query.dto";
export { CreateMenuDto } from "./menu/dto/create-menu.dto";
export { UpdateMenuDto } from "./menu/dto/update-menu.dto";
export { MenuResponseDto } from "./menu/dto/menu-response.dto";
export { CreateDeptDto } from "./dept/dto/create-dept.dto";
export { UpdateDeptDto } from "./dept/dto/update-dept.dto";
export {
  DeptOptionDto,
  DeptRemoveResponseDto,
  DeptResponseDto,
} from "./dept/dto/dept-response.dto";
export { ListOperationLogDto } from "./log/dto/list-operation-log.dto";
export { ListLoginLogDto } from "./log/dto/list-login-log.dto";
export {
  LoginLogListResponseDto,
  LoginLogResponseDto,
  OperationLogListResponseDto,
  OperationLogResponseDto,
  OperationLogSummaryDto,
} from "./log/dto/log-response.dto";
export { CleanLogQueryDto } from "./log/dto/clean-log-query.dto";
export {
  SensitiveFieldQueryDto,
  SensitiveFieldsResponseDto,
} from "./log/dto/sensitive-access.dto";
export {
  LogCleanupTaskAcceptedDto,
  LogCleanupTaskResponseDto,
} from "./log/dto/log-cleanup-task.dto";
export { CreateFeatureFlagDto } from "./feature-flag/dto/create-feature-flag.dto";
export { UpdateFeatureFlagDto } from "./feature-flag/dto/update-feature-flag.dto";
export { ListFeatureFlagDto } from "./feature-flag/dto/list-feature-flag.dto";
export {
  FeatureFlagListResponseDto,
  FeatureFlagResponseDto,
} from "./feature-flag/dto/feature-flag-response.dto";

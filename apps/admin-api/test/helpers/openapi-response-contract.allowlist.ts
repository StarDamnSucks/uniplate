/**
 * @file 运行时 OpenAPI 响应契约白名单
 *
 * 已知不一致必须逐条列在这里，并精确到 method + path + status + signature：
 * - `path` 使用 api-swagger.json 的路径模板（未声明的路径才使用实际路径）；
 * - `signature` 是校验器给出的精确错误签名，例如
 *   `type:/data/deptId`、`required:/data:redis`、`status:201`、`method:PUT`。
 *
 * 禁止整接口、整类错误或通配符豁免；修复对应 DTO / 装饰器后应同步删除条目。
 * 数组长度即当前已知不一致总数（test/openapi-response-contract.test.ts 会校验
 * 每条都有非空 reason 且无重复键）。
 */
export interface OpenApiResponseContractAllowlistEntry {
  /** HTTP 方法（大写） */
  method: string;
  /** OpenAPI 路径模板或（路径未声明时）实际请求路径 */
  path: string;
  /** HTTP 状态码 */
  status: number;
  /** 精确错误签名 */
  signature: string;
  /** 为什么暂不修复 / 后续如何修复 */
  reason: string;
}

/**
 * 已知不一致白名单（共 4 条，均为真实会返回但控制器未声明的错误状态码）
 *
 * 背景：#326 的运行时契约校验在现有集成用例上首次暴露这 4 个状态码。
 * 它们不属于本次「响应体 schema 校验」范围，修复需要改控制器装饰器并重新
 * 生成 api-swagger.json / api-schema.d.ts，按接口逐条跟进；先精确登记，
 * 修复一条删一条，任何新的状态码或响应体不一致都会立即使测试变红。
 */
export const OPENAPI_RESPONSE_CONTRACT_ALLOWLIST: readonly OpenApiResponseContractAllowlistEntry[] =
  [
    {
      // unlockAccount() 在用户不存在或未被锁定时抛 404，控制器只声明了 2xx 与通用错误
      method: "POST",
      path: "/auth/unlock",
      status: 404,
      signature: "status:404",
      reason:
        "用户不存在/未被锁定时服务抛 404，AuthController.unlock 未声明 404 响应（待补文档）",
    },
    {
      // 该接口要求 system:user:edit，PermissionsGuard 无权限时真实返回 403；
      // AuthController 未挂 @ApiBearerAuth，swagger 后处理未补 403
      method: "POST",
      path: "/auth/unlock",
      status: 403,
      signature: "status:403",
      reason:
        "@RequirePermissions 守卫无权限时返回 403，AuthController.unlock 缺少安全声明导致文档未生成 403（待补文档）",
    },
    {
      // batchUpdateStatus() 任一用户不存在时整批回滚并抛 404，控制器未声明 404
      method: "PATCH",
      path: "/sys-users/batch/status",
      status: 404,
      signature: "status:404",
      reason:
        "批量改状态在任一用户不存在时整批回滚返回 404，控制器未声明 404 响应（待补文档）",
    },
    {
      // batchRemove() 任一用户不存在时整批回滚并抛 404，控制器未声明 404
      method: "DELETE",
      path: "/sys-users/batch",
      status: 404,
      signature: "status:404",
      reason:
        "批量删除在任一用户不存在时整批回滚返回 404，控制器未声明 404 响应（待补文档）",
    },
  ];

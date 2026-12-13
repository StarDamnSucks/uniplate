/**
 * @file 当前登录用户类型定义
 *
 * 定义通过 JWT 认证后注入到 request.user 的用户信息结构。
 * 由 JwtStrategy.validate() 生成，供守卫、拦截器、控制器使用。
 */

/**
 * 当前登录用户信息
 *
 * 从 JWT payload 中解码，每次请求无需查询数据库
 */
export interface CurrentUser {
  /** 用户ID */
  id: string;
  /** 用户名 */
  username: string;
  /** 昵称 */
  nickname: string;
  /** 用户类型（如 'admin'） */
  userType: string;
  /** 是否管理员 */
  isAdmin: boolean;
  /** 部门ID */
  deptId: string | null;
  /** 角色ID列表 */
  roleIds: string[];
  /** 用户状态（1=正常 0=停用） */
  status: number;
  /** 是否需要强制修改密码 */
  mustChangePassword?: boolean;
}

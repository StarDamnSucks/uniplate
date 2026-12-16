/**
 * @file 软删除领域异常
 *
 * Prisma 软删除扩展在拦截到语义不明确的写操作（upsert、物理 delete）
 * 时抛出。它表示开发者误用，而不是请求参数错误，因此不继承
 * HttpException；全局异常过滤器会把它当作 500 并记录日志。
 */

/** 软删除模型上的禁用操作异常 */
export class SoftDeleteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SoftDeleteError";
  }
}

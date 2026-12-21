/**
 * @file 请求上下文拦截器
 *
 * 在 JwtAuthGuard 执行后，将当前登录用户信息写入 AsyncLocalStorage，
 * 使 Prisma middleware 能在不传参的情况下获取用户信息。
 *
 * 执行顺序：Middleware → Guards (JwtAuthGuard 注入 user) → 本拦截器 → Controller → Prisma
 *
 * 注意：AsyncLocalStorage.run() 在回调函数执行完毕后会自动清理存储，
 * 无论回调是正常完成还是抛出异常，都不会导致内存泄漏。
 */

import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from "@nestjs/common";
import { Observable } from "rxjs";
import { requestContextStore } from "../request-context";
import type { AuthenticatedRequest } from "../types/authenticated-request";

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = request.user;

    if (user?.id) {
      // 将 RxJS Observable 管道包裹在 AsyncLocalStorage 上下文中。
      // run() 返回订阅对象，作为 Observable 的 teardown 交给 RxJS，
      // 客户端断开/应用关闭时可正确取消上游订阅。
      return new Observable((subscriber) =>
        requestContextStore.run(
          {
            // 保留 RequestIdMiddleware 写入的 requestId，慢查询等日志依赖它
            ...requestContextStore.getStore(),
            userId: user.id,
            username: user.username || "",
          },
          () => next.handle().subscribe(subscriber),
        ),
      );
    }

    // 未认证请求，直接放行
    return next.handle();
  }
}

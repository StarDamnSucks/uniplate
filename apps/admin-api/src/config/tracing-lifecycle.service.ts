/**
 * @file 应用关闭时 flush OpenTelemetry
 */

import { Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { shutdownTracing } from "./tracing";

/**
 * 挂到 AppModule 生命周期：Nest 关闭应用（含 SIGTERM/SIGINT）时
 * 先 flush 缓冲中的 span 再退出，避免最后一批链路丢失。
 */
@Injectable()
export class TracingLifecycleService implements OnApplicationShutdown {
  /** 应用关闭时关闭 SDK 并 flush span */
  async onApplicationShutdown(): Promise<void> {
    await shutdownTracing();
  }
}

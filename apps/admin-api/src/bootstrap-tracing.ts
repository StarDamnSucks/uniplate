/**
 * @file 入口侧副作用：加载 .env 并启动 OpenTelemetry
 *
 * 必须是 main.ts 的第一个 import：在 @nestjs/core、AppModule、express、
 * ioredis、@prisma/client 等模块求值之前完成 .env 加载与 SDK 启动，
 * 自动插桩才能在这些模块首次 require 时生效。未配置 OTLP 端点时
 * startTracing 为 no-op，不产生任何行为差异。
 */

import * as path from "path";
import * as dotenv from "dotenv";
import { startTracing } from "./config/tracing";

// ts-node 运行时 CWD 可能是项目根目录，需要用绝对路径定位到本模块
const envPath = path.resolve(__dirname, "../.env");
dotenv.config({ path: envPath });

startTracing();

/**
 * @file 操作日志本地持久化 spool
 *
 * 进程内队列无法抵抗 SIGKILL / 断电。投递前先把记录写入本地磁盘的一个
 * 独立文件（写临时文件 → fsync → 原子 rename → 尽力 fsync 目录），写库或
 * 死信确认后再删除文件；进程重启时扫描目录重放未确认记录。
 *
 * 语义为 at-least-once：已落盘记录不会因进程崩溃丢失，但写库成功、删除
 * 文件前崩溃时重启后会重复投递一次。重复投递由 payload 的 deliveryKey 在
 * 写入端去重（见 PrismaOperationLogWriter），不会产生重复审计行。
 */

import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { Logger } from "@nestjs/common";

import type { OperationLogPayload } from "../interfaces/operation-log-writer";

/** 一条待重放的操作日志 */
export interface OperationLogSpoolEntry {
  /** spool 文件名，删除时作为句柄 */
  id: string;
  /** 已还原 BigInt 与 Date 的日志数据 */
  data: OperationLogPayload;
}

/** 操作日志 spool 抽象（测试可替换） */
export interface OperationLogSpool {
  /** 持久化一条记录，返回可用于后续确认删除的 id */
  append(data: OperationLogPayload): Promise<string>;
  /** 列出所有未确认记录（按写入时间顺序）；损坏文件应被隔离而不是抛错 */
  list(): Promise<OperationLogSpoolEntry[]>;
  /** 确认投递成功，删除对应文件；文件不存在时应幂等成功 */
  remove(id: string): Promise<void>;
}

const logger = new Logger("OperationLogSpool");

const SPOOL_ID_PATTERN = /^\d{16}-\d{8}-\d+-[0-9a-f-]+\.json$/;
const DISABLED_VALUES = new Set(["off", "false", "disabled"]);

let spoolSequence = 0;

/** 生成按时间与进程内顺序可排序的 spool 文件名 */
function nextSpoolId(): string {
  spoolSequence += 1;
  const timestamp = Date.now().toString().padStart(16, "0");
  const sequence = spoolSequence.toString().padStart(8, "0");
  return `${timestamp}-${sequence}-${process.pid}-${randomUUID()}.json`;
}

/** 日志 payload 中值为 string 的字段名 */
type PayloadStringField = {
  [K in keyof OperationLogPayload]-?: OperationLogPayload[K] extends string
    ? K
    : never;
}[keyof OperationLogPayload];

/** 日志 payload 中值为 number 的字段名 */
type PayloadNumberField = {
  [K in keyof OperationLogPayload]-?: OperationLogPayload[K] extends number
    ? K
    : never;
}[keyof OperationLogPayload];

/**
 * 序列化操作日志：BigInt 以十进制字符串保存，Date 走 JSON 的 ISO 字符串。
 * 不依赖 JS 默认 JSON 序列化对 BigInt 抛错的限制。
 */
export function serializeOperationLogPayload(data: OperationLogPayload): string {
  return JSON.stringify(data, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

/**
 * 反序列化并严格校验 spool 文件内容，还原 userId/deptId 的 BigInt 与
 * operationTime 的 Date；任何字段缺失或类型错误都视为损坏文件。
 */
export function deserializeOperationLogPayload(
  raw: string,
): OperationLogPayload {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("操作日志 spool 内容必须是 JSON 对象");
  }
  const record = parsed as Record<string, unknown>;

  const readString = (key: PayloadStringField): string => {
    const value = record[key];
    if (typeof value !== "string") {
      throw new Error(`操作日志 spool 字段 ${key} 必须是字符串`);
    }
    return value;
  };
  const readNumber = (key: PayloadNumberField): number => {
    const value = record[key];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`操作日志 spool 字段 ${key} 必须是有限数字`);
    }
    return value;
  };
  const readBigInt = (key: "userId" | "deptId"): bigint => {
    const value = record[key];
    if (typeof value !== "string" || !/^-?\d+$/.test(value)) {
      throw new Error(`操作日志 spool 字段 ${key} 必须是数字字符串`);
    }
    return BigInt(value);
  };
  const readDeliveryKey = (): string => {
    const value = record["deliveryKey"];
    // 升级前落盘的记录没有幂等键：补一个新的继续投递，不能当损坏文件隔离
    if (value === undefined) return randomUUID();
    if (typeof value !== "string" || value.length === 0) {
      throw new Error("操作日志 spool 字段 deliveryKey 必须是非空字符串");
    }
    return value;
  };

  const operationTimeRaw = record["operationTime"];
  if (typeof operationTimeRaw !== "string") {
    throw new Error("操作日志 spool 字段 operationTime 必须是时间字符串");
  }
  const operationTime = new Date(operationTimeRaw);
  if (Number.isNaN(operationTime.getTime())) {
    throw new Error("操作日志 spool 字段 operationTime 不是合法时间");
  }

  return {
    deliveryKey: readDeliveryKey(),
    businessType: readNumber("businessType"),
    requestMethod: readNumber("requestMethod"),
    requestModule: readString("requestModule"),
    requestUrl: readString("requestUrl"),
    calledMethod: readString("calledMethod"),
    operatorType: readNumber("operatorType"),
    userId: readBigInt("userId"),
    username: readString("username"),
    operatorIp: readString("operatorIp"),
    operatorLocation: readString("operatorLocation"),
    deptId: readBigInt("deptId"),
    deptName: readString("deptName"),
    operationParam: readString("operationParam"),
    operationResult: readString("operationResult"),
    status: readNumber("status"),
    errorStack: readString("errorStack"),
    costTime: readNumber("costTime"),
    operationTime,
  };
}

/** 基于本地目录的操作日志 spool，每条记录一个独立 JSON 文件 */
export class FileOperationLogSpool implements OperationLogSpool {
  constructor(private readonly dir: string) {}

  /** 落盘一条日志，成功返回 spool 文件名 */
  async append(data: OperationLogPayload): Promise<string> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const id = nextSpoolId();
    const tmpPath = join(this.dir, `.${id}.tmp`);
    const finalPath = join(this.dir, id);
    const serialized = serializeOperationLogPayload(data);

    let handle: FileHandle | undefined;
    try {
      handle = await open(tmpPath, "wx", 0o600);
      await handle.writeFile(serialized, "utf8");
      // 内容必须先落盘，再让文件名对读端可见
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(tmpPath, finalPath);
      await this.syncDirectory();
      return id;
    } catch (error) {
      if (handle) {
        await handle.close().catch(() => undefined);
      }
      await unlink(tmpPath).catch(() => undefined);
      throw error;
    }
  }

  /** 按文件名顺序扫描未确认记录；损坏文件改名隔离，不阻塞其他记录 */
  async list(): Promise<OperationLogSpoolEntry[]> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if (isErrnoCode(error, "ENOENT")) {
        return [];
      }
      throw error;
    }

    names.sort();
    const entries: OperationLogSpoolEntry[] = [];
    for (const name of names) {
      const filePath = join(this.dir, name);
      if (name.startsWith(".")) {
        // 上次崩溃留下的未完成临时文件，内容未 fsync，直接清理
        if (name.endsWith(".tmp")) {
          await unlink(filePath).catch(() => undefined);
        }
        continue;
      }
      if (!name.endsWith(".json")) {
        continue;
      }
      // I/O 读取失败不代表文件损坏：让异常抛出，记录原样保留到下次启动
      const raw = await readFile(filePath, "utf8");
      try {
        entries.push({ id: name, data: deserializeOperationLogPayload(raw) });
      } catch (error) {
        const corruptPath = `${filePath}.corrupt`;
        logger.error(
          `操作日志 spool 文件损坏，已隔离为 ${corruptPath}：${errorMessage(error)}`,
        );
        await rename(filePath, corruptPath).catch(() => undefined);
      }
    }
    return entries;
  }

  /** 删除已确认投递的 spool 文件；文件已不存在时幂等成功 */
  async remove(id: string): Promise<void> {
    if (!SPOOL_ID_PATTERN.test(id)) {
      throw new Error(`非法的操作日志 spool 文件名：${id}`);
    }
    try {
      await unlink(join(this.dir, id));
    } catch (error) {
      if (!isErrnoCode(error, "ENOENT")) {
        throw error;
      }
    }
  }

  /** 尽力 fsync 目录；部分平台/文件系统不支持目录 fsync，失败不影响已完成的 rename */
  private async syncDirectory(): Promise<void> {
    let handle: FileHandle | undefined;
    try {
      handle = await open(this.dir, "r");
      await handle.sync();
    } catch {
      // 目录 fsync 不是所有平台都支持，rename 已保证文件完整可见
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
}

function isErrnoCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 从环境变量构造默认 spool：
 * - 显式设置 OPERATION_LOG_SPOOL_DIR=off/false/disabled 可关闭；
 * - 测试环境（NODE_ENV=test）未显式配置时关闭，避免单元测试写磁盘；
 * - 其余环境默认写入 `<cwd>/data/operation-log-spool`。
 */
export function createOperationLogSpoolFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): OperationLogSpool | undefined {
  const configured = env["OPERATION_LOG_SPOOL_DIR"]?.trim();
  if (configured && DISABLED_VALUES.has(configured.toLowerCase())) {
    return undefined;
  }
  if (!configured && env["NODE_ENV"] === "test") {
    return undefined;
  }
  const dir =
    configured || resolve(process.cwd(), "data", "operation-log-spool");
  return new FileOperationLogSpool(dir);
}

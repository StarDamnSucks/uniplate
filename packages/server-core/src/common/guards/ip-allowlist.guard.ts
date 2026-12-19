/**
 * @file IP 白名单守卫
 *
 * 通过 ADMIN_IP_ALLOWLIST 限制可访问管理 API 的客户端 IP。
 * 支持精确 IP 与 CIDR（IPv4/IPv6），空值表示不限制（默认）。
 *
 * 注意：
 * - 依赖 Express 的 trust proxy 配置解析真实客户端 IP（生产 nginx 已默认 TRUST_PROXY=1）
 * - /health、/health/live、/health/ready 始终放行，避免容器健康检查被白名单拦截
 */

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";
import { Request } from "express";
import ipaddr from "ipaddr.js";
import { ERROR_CODES } from "@uniplate/contracts";
import { getClientIp } from "../utils/get-client-ip";

/** 缓存解析后的白名单，避免每个请求重复 split */
let cachedRaw: string | undefined;
let cachedEntries: string[] = [];

function getAllowlist(): string[] {
  const raw = process.env["ADMIN_IP_ALLOWLIST"]?.trim() ?? "";
  if (raw === cachedRaw) return cachedEntries;
  cachedRaw = raw;
  cachedEntries = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return cachedEntries;
}

function matches(ip: string, entry: string): boolean {
  try {
    const address = ipaddr.process(ip);

    if (entry.includes("/")) {
      const cidr = ipaddr.parseCIDR(entry.trim());
      return address.match(cidr);
    }

    return address.toString() === ipaddr.process(entry.trim()).toString();
  } catch {
    return false;
  }
}

/**
 * 归一化请求路径
 *
 * Express 默认不区分大小写且忽略尾斜杠，`/Health/` 与 `/health` 会命中
 * 同一个 health controller，白名单例外必须按同一路径处理。
 */
function normalizePath(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return (trimmed.length > 0 ? trimmed : "/").toLowerCase();
}

/**
 * 是否健康检查路径
 *
 * 兼容旧探针使用的 /health，以及拆分后的 /health/live、/health/ready。
 */
function isHealthPath(path: string): boolean {
  const normalized = normalizePath(path);
  return (
    normalized === "/health" ||
    normalized === "/health/live" ||
    normalized === "/health/ready"
  );
}

@Injectable()
export class IpAllowlistGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    // 仅健康检查始终放行；/metrics 也受白名单约束
    if (isHealthPath(request.path)) return true;

    const allowlist = getAllowlist();
    if (allowlist.length === 0) return true;

    const ip = getClientIp(request);
    if (!ip || !allowlist.some((entry) => matches(ip, entry))) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN, message: "当前 IP 不在允许访问范围内" });
    }

    return true;
  }
}

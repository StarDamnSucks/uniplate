/**
 * @file 领域模块独立装配测试
 *
 * 每个用例只导入单个领域模块，断言该模块对外导出的 Service/Provider 都能解析。
 * 领域模块必须自己显式导入 ServerCoreModule（基础设施）与 RbacModule 等业务依赖；
 * 若漏声明 imports，这里会直接 DI 失败，从而把依赖缺口钉在模块图上。
 */
import { Test } from "@nestjs/testing";
import { describe, expect, it, vi } from "vitest";

import {
  OPERATION_LOG_WRITER,
  PrismaService,
  RedisService,
} from "@uniplate/server-core";
import { AuthModule } from "../auth/auth.module";
import { AuthService } from "../auth/auth.service";
import { SysDeptModule } from "../dept/sys-dept.module";
import { SysDeptService } from "../dept/sys-dept.service";
import { SensitiveAccessAuditService } from "../log/sensitive-access-audit.service";
import { SysLogModule } from "../log/sys-log.module";
import { SysLogService } from "../log/sys-log.service";
import { SysMenuModule } from "../menu/sys-menu.module";
import { SysMenuService } from "../menu/sys-menu.service";
import { RbacModule } from "../rbac/rbac.module";
import { RbacCacheService } from "../rbac/rbac-cache.service";
import { SysRoleModule } from "../role/sys-role.module";
import { SysRoleService } from "../role/sys-role.service";
import { SysUserModule } from "../user/sys-user.module";
import { SysUserService } from "../user/sys-user.service";
import { SysFeatureFlagModule } from "../feature-flag/sys-feature-flag.module";
import { SysFeatureFlagService } from "../feature-flag/sys-feature-flag.service";

/**
 * 任意属性都返回 vi.fn() 的 Prisma 替身，避免构造期访问具体 model 时报错。
 *
 * 必须让 `then`/`catch`/`finally` 与 Symbol 属性返回 undefined：否则这个替身
 * 会被当成 thenable，Nest 编译期 await provider 时永远不 resolve。
 */
const prismaMock = new Proxy({}, {
  get: (_target, prop) => {
    if (typeof prop === "symbol") return undefined;
    if (prop === "then" || prop === "catch" || prop === "finally") {
      return undefined;
    }
    return vi.fn();
  },
}) as unknown as PrismaService;

/** 最小 Redis 替身：构造期只用 getClient，其余方法按需给出 */
const redisMock = {
  getClient: () => ({
    on: vi.fn(),
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    incr: vi.fn(),
    expire: vi.fn(),
    eval: vi.fn(),
    defineCommand: vi.fn(),
    scanStream: vi.fn(() => (async function* () {})()),
  }),
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  incr: vi.fn(),
  execBatch: vi.fn(),
  scanStream: vi.fn(),
} as unknown as RedisService;

interface ModuleCase {
  /** 模块名，用于用例标题 */
  name: string;
  /** 被单独装配的领域模块 */
  module: unknown;
  /** 该模块对外导出的 token */
  exported: unknown[];
}

const cases: ModuleCase[] = [
  { name: "RbacModule", module: RbacModule, exported: [RbacCacheService] },
  {
    name: "SysUserModule",
    module: SysUserModule,
    exported: [SysUserService],
  },
  {
    name: "SysRoleModule",
    module: SysRoleModule,
    exported: [SysRoleService],
  },
  {
    name: "SysMenuModule",
    module: SysMenuModule,
    exported: [SysMenuService],
  },
  {
    name: "SysDeptModule",
    module: SysDeptModule,
    exported: [SysDeptService],
  },
  { name: "AuthModule", module: AuthModule, exported: [AuthService] },
  {
    name: "SysLogModule",
    module: SysLogModule,
    exported: [SysLogService, OPERATION_LOG_WRITER, SensitiveAccessAuditService],
  },
  {
    name: "SysFeatureFlagModule",
    module: SysFeatureFlagModule,
    exported: [SysFeatureFlagService],
  },
];

describe.each(cases)("$name 单独装配", ({ module, exported }) => {
  it(
    "只导入单个领域模块即可解析全部导出",
    async () => {
      const moduleRef = await Test.createTestingModule({
        // 领域模块自己声明 ServerCoreModule（Prisma/Redis）与业务模块依赖。
        imports: [module as never],
      })
        .overrideProvider(PrismaService)
        .useValue(prismaMock)
        .overrideProvider(RedisService)
        .useValue(redisMock)
        .compile();

      try {
        for (const token of exported) {
          expect(moduleRef.get(token as never, { strict: false })).toBeDefined();
        }
      } finally {
        await moduleRef.close();
      }
    },
    30_000,
  );
});

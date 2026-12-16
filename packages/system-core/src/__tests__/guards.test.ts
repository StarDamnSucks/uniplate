import { describe, expect, it } from "vitest";
import { APP_GUARD } from "@nestjs/core";
import type { CanActivate } from "@nestjs/common";

import {
  DevSkipThrottlerGuard,
  IpAllowlistGuard,
} from "@uniplate/server-core";

import { CORE_GUARDS, buildCoreGuardProviders } from "../guards";
import { JwtAuthGuard } from "../auth/jwt-auth.guard";
import { MustChangePasswordGuard } from "../auth/must-change-password.guard";
import { PermissionsGuard } from "../rbac/permissions.guard";

describe("CORE_GUARDS", () => {
  it("顺序固定", () => {
    expect(CORE_GUARDS).toEqual([
      DevSkipThrottlerGuard,
      IpAllowlistGuard,
      JwtAuthGuard,
      MustChangePasswordGuard,
      PermissionsGuard,
    ]);
  });

  it("可替换 auth/permissions", () => {
    class MockAuth implements CanActivate {
      canActivate() {
        return true;
      }
    }
    class MockPerm implements CanActivate {
      canActivate() {
        return true;
      }
    }
    const providers = buildCoreGuardProviders({
      jwtAuthGuard: MockAuth,
      permissionsGuard: MockPerm,
    });
    expect(providers.map((item) => item.useClass)).toEqual([
      DevSkipThrottlerGuard,
      IpAllowlistGuard,
      MockAuth,
      MustChangePasswordGuard,
      MockPerm,
    ]);
    expect(providers.every((item) => item.provide === APP_GUARD)).toBe(true);
  });

  it("只替换 jwt 时其余守卫保持生产实现", () => {
    class MockAuth implements CanActivate {
      canActivate() {
        return true;
      }
    }
    const providers = buildCoreGuardProviders({ jwtAuthGuard: MockAuth });
    expect(providers.map((item) => item.useClass)).toEqual([
      DevSkipThrottlerGuard,
      IpAllowlistGuard,
      MockAuth,
      MustChangePasswordGuard,
      PermissionsGuard,
    ]);
  });
});

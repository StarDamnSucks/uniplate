/**
 * @file 限流 tracker 用户身份解析测试
 *
 * 口径：合法 Access Token 按 userId，匿名 / 无效 Token 按客户端 IP。
 */
import { JwtService } from "@nestjs/jwt";
import { ThrottlerIdentityService } from "../throttler-identity.service";
import {
  JWT_ALGORITHM,
  JWT_AUDIENCE,
  JWT_ISSUER,
} from "../jwt-config";

const SECRET = "throttler-identity-test-secret";

function createService(secret = SECRET): {
  service: ThrottlerIdentityService;
  jwt: JwtService;
} {
  const jwt = new JwtService({
    secret,
    signOptions: {
      algorithm: JWT_ALGORITHM,
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    },
    verifyOptions: {
      algorithms: [JWT_ALGORITHM],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    },
  });
  return { service: new ThrottlerIdentityService(jwt), jwt };
}

function signAccess(jwt: JwtService, sub = "1001"): string {
  return jwt.sign(
    { sub, tokenType: "access", username: "tester" },
    { expiresIn: "15m" },
  );
}

function makeRequest(headers: Record<string, string> = {}, ip = "203.0.113.7") {
  return { headers, ip, socket: { remoteAddress: ip } };
}

describe("ThrottlerIdentityService", () => {
  it("合法 Access Token 应按 userId 计数，不受客户端 IP 影响", () => {
    const { service, jwt } = createService();
    const token = signAccess(jwt, "1001");

    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${token}` }, "203.0.113.7"),
      ),
    ).toBe("user:1001");
    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${token}` }, "198.51.100.9"),
      ),
    ).toBe("user:1001");
  });

  it("同一出口 IP 的不同用户应落在不同桶", () => {
    const { service, jwt } = createService();
    const a = signAccess(jwt, "1001");
    const b = signAccess(jwt, "1002");

    const trackerA = service.resolveTracker(
      makeRequest({ authorization: `Bearer ${a}` }, "203.0.113.7"),
    );
    const trackerB = service.resolveTracker(
      makeRequest({ authorization: `Bearer ${b}` }, "203.0.113.7"),
    );

    expect(trackerA).toBe("user:1001");
    expect(trackerB).toBe("user:1002");
    expect(trackerA).not.toBe(trackerB);
  });

  it("没有 Authorization 头时按客户端 IP 计数", () => {
    const { service } = createService();
    expect(service.resolveTracker(makeRequest({}, "203.0.113.7"))).toBe(
      "ip:203.0.113.7",
    );
  });

  it("scheme 大小写不敏感，bearer 小写也能识别用户", () => {
    const { service, jwt } = createService();
    const token = signAccess(jwt, "1001");
    expect(
      service.resolveTracker(
        makeRequest({ authorization: `bearer ${token}` }, "203.0.113.7"),
      ),
    ).toBe("user:1001");
  });

  it("伪造签名的 Token 应退回 IP 桶，不能冒用他人的 userId", () => {
    const { service } = createService();
    const attacker = createService("attacker-secret");
    const forged = signAccess(attacker.jwt, "1001");

    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${forged}` }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("篡改 payload 的 Token 应退回 IP 桶", () => {
    const { service, jwt } = createService();
    const token = signAccess(jwt, "1001");
    const [header, payload, signature] = token.split(".");
    const decoded = JSON.parse(
      Buffer.from(payload!, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    decoded["sub"] = "1";
    const tampered = `${header}.${Buffer.from(JSON.stringify(decoded)).toString("base64url")}.${signature}`;

    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${tampered}` }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("过期 Token 应退回 IP 桶", () => {
    const { service, jwt } = createService();
    const expired = jwt.sign(
      { sub: "1001", tokenType: "access" },
      { expiresIn: -10 },
    );
    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${expired}` }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("issuer / audience 不匹配的 Token 应退回 IP 桶", () => {
    const { service } = createService();
    const wrongAudience = new JwtService({
      secret: SECRET,
      signOptions: {
        algorithm: JWT_ALGORITHM,
        issuer: JWT_ISSUER,
        audience: "someone-else",
      },
    }).sign({ sub: "1001", tokenType: "access" });

    expect(
      service.resolveTracker(
        makeRequest(
          { authorization: `Bearer ${wrongAudience}` },
          "203.0.113.7",
        ),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("Refresh Token（tokenType=refresh）应退回 IP 桶", () => {
    const { service, jwt } = createService();
    const refresh = jwt.sign(
      { sub: "1001", tokenType: "refresh", jti: "session-1" },
      { expiresIn: "7d" },
    );
    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${refresh}` }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("带 jti 的 Access Token 按 JwtStrategy 口径视为无效，退回 IP 桶", () => {
    const { service, jwt } = createService();
    const withJti = jwt.sign(
      { sub: "1001", tokenType: "access", jti: "unexpected" },
      { expiresIn: "15m" },
    );
    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${withJti}` }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("缺少 sub 的 Token 应退回 IP 桶", () => {
    const { service, jwt } = createService();
    const noSub = jwt.sign({ tokenType: "access" }, { expiresIn: "15m" });
    expect(
      service.resolveTracker(
        makeRequest({ authorization: `Bearer ${noSub}` }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("非法 Authorization 头或垃圾 Token 不应抛异常，按 IP 计数", () => {
    const { service } = createService();
    expect(
      service.resolveTracker(
        makeRequest({ authorization: "Basic abc" }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
    expect(
      service.resolveTracker(
        makeRequest({ authorization: "Bearer not-a-jwt" }, "203.0.113.7"),
      ),
    ).toBe("ip:203.0.113.7");
  });

  it("IPv6 客户端按 /64 前缀合并，IPv4-mapped 地址还原为 IPv4", () => {
    const { service } = createService();
    expect(
      service.resolveTracker(makeRequest({}, "2001:db8:1:2::10")),
    ).toBe("ip:2001:db8:1:2::/64");
    expect(
      service.resolveTracker(makeRequest({}, "2001:db8:1:2:ffff::99")),
    ).toBe("ip:2001:db8:1:2::/64");
    expect(
      service.resolveTracker(makeRequest({}, "::ffff:192.0.2.10")),
    ).toBe("ip:192.0.2.10");
  });

  it("请求没有 ip 时退回 socket.remoteAddress", () => {
    const { service } = createService();
    expect(
      service.resolveTracker({ headers: {}, socket: { remoteAddress: "192.0.2.5" } }),
    ).toBe("ip:192.0.2.5");
  });
});

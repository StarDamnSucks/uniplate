/**
 * @file 优雅关闭编排测试
 *
 * 验证 #351：先停止接收新请求并等待在途请求，再并发 drain 日志，
 * 最后才关闭应用释放 Prisma/Redis 连接；同时覆盖信号重投递与失败退出。
 */
import { Logger } from "@nestjs/common";
import { EventEmitter } from "node:events";
import { createServer, get as httpGet } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  closeHttpServer,
  registerGracefulShutdown,
  shutdownGracefully,
  type ClosableHttpServer,
  type ShutdownProcess,
} from "@/config/graceful-shutdown";

/** 创建可控的假 HTTP 服务 */
function createFakeServer(
  events: string[],
  onClose?: (callback: () => void) => void,
): ClosableHttpServer {
  return {
    listening: true,
    close: (callback) => {
      events.push("http.close");
      if (onClose) {
        onClose(callback);
        return;
      }
      callback();
    },
    closeIdleConnections: () => {
      events.push("http.closeIdle");
    },
  };
}

describe("优雅关闭编排", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("先等待 HTTP 关闭，再并发 drain 日志，最后才断开 Prisma/Redis", async () => {
    const events: string[] = [];
    let releaseOperationDrain!: () => void;
    let prismaConnected = true;
    let redisConnected = true;

    const server = createFakeServer(events, (callback) => {
      setTimeout(() => {
        events.push("http.closed");
        callback();
      }, 0);
    });

    const shutdown = shutdownGracefully({
      httpServer: server,
      onShutdownStart: () => {
        events.push("shutdown.start");
      },
      drains: [
        async () => {
          events.push("drain.operation.start");
          await new Promise<void>((resolve) => {
            releaseOperationDrain = resolve;
          });
          expect(prismaConnected).toBe(true);
          expect(redisConnected).toBe(true);
          events.push("drain.operation.done");
        },
        async () => {
          events.push("drain.login.start");
          await Promise.resolve();
          expect(prismaConnected).toBe(true);
          expect(redisConnected).toBe(true);
          events.push("drain.login.done");
        },
      ],
      closeApp: async () => {
        events.push("app.close");
        prismaConnected = false;
        redisConnected = false;
      },
    });

    // 登录日志先完成，操作日志仍被挂起：证明两个 drain 并行且都早于 app.close
    await vi.waitFor(() => expect(events).toContain("drain.login.done"));
    expect(events[0]).toBe("shutdown.start");
    expect(events.indexOf("shutdown.start")).toBeLessThan(
      events.indexOf("http.close"),
    );
    expect(events).toContain("http.closed");
    expect(events.indexOf("http.closed")).toBeLessThan(
      events.indexOf("drain.operation.start"),
    );
    expect(events.indexOf("http.closed")).toBeLessThan(
      events.indexOf("drain.login.start"),
    );
    expect(events).not.toContain("app.close");

    releaseOperationDrain();
    await shutdown;

    expect(events.at(-1)).toBe("app.close");
    expect(prismaConnected).toBe(false);
    expect(redisConnected).toBe(false);
  });

  it("关闭监听时拒绝新连接，并等待在途请求完成后再 drain", async () => {
    const events: string[] = [];
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });

    const server = createServer((_req, res) => {
      markStarted();
      void responseGate.then(() => {
        events.push("http.response");
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const { port } = server.address() as AddressInfo;

    try {
      const requestDone = new Promise<{
        status: number | undefined;
        body: string;
      }>((resolve, reject) => {
        const request = httpGet(`http://127.0.0.1:${port}/`, (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => {
            body += chunk;
          });
          res.on("end", () => resolve({ status: res.statusCode, body }));
        });
        request.on("error", reject);
      });

      await started;
      const shutdown = shutdownGracefully({
        httpServer: server,
        drains: [
          async () => {
            events.push("drain");
          },
        ],
        closeApp: async () => {
          events.push("app.close");
        },
      });

      await vi.waitFor(() => expect(server.listening).toBe(false));
      await expect(
        new Promise<void>((resolve, reject) => {
          const request = httpGet(`http://127.0.0.1:${port}/new`, () =>
            resolve(),
          );
          request.on("error", reject);
        }),
      ).rejects.toMatchObject({ code: "ECONNREFUSED" });

      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(events).not.toContain("drain");

      releaseResponse();
      await expect(requestDone).resolves.toEqual({ status: 200, body: "ok" });
      await shutdown;
      expect(events).toEqual(["http.response", "drain", "app.close"]);
    } finally {
      releaseResponse();
      if (server.listening) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      server.closeAllConnections();
    }
  });

  it("HTTP 服务未监听时跳过关闭并继续释放资源", async () => {
    const events: string[] = [];
    const close = vi.fn();

    await shutdownGracefully({
      httpServer: { listening: false, close },
      drains: [
        async () => {
          events.push("drain");
        },
      ],
      closeApp: async () => {
        events.push("app.close");
      },
    });

    expect(close).not.toHaveBeenCalled();
    expect(events).toEqual(["drain", "app.close"]);
  });

  it("已停止的 HTTP 服务忽略 ERR_SERVER_NOT_RUNNING", async () => {
    const server: ClosableHttpServer = {
      listening: true,
      close: (callback) => {
        const error = Object.assign(new Error("server is not running"), {
          code: "ERR_SERVER_NOT_RUNNING",
        });
        callback(error);
      },
    };

    await expect(closeHttpServer(server)).resolves.toBeUndefined();
  });

  it("单个 drain 失败时仍等待其余步骤并关闭应用", async () => {
    const events: string[] = [];

    await expect(
      shutdownGracefully({
        httpServer: { listening: false, close: vi.fn() },
        drains: [
          async () => {
            throw new Error("操作日志 drain 失败");
          },
          async () => {
            events.push("drain.login.done");
          },
        ],
        closeApp: async () => {
          events.push("app.close");
        },
      }),
    ).rejects.toThrow("操作日志 drain 失败");

    expect(events).toEqual(["drain.login.done", "app.close"]);
  });

  it("收到终止信号后只执行一次关闭，完成后重新投递信号", async () => {
    const logSpy = vi
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
    const emitter = new EventEmitter();
    const events: string[] = [];
    let releaseDrain!: () => void;
    const kill = vi.fn(() => true);
    const exit = vi.fn();
    const fakeProcess = {
      pid: 4321,
      on: emitter.on.bind(emitter),
      removeListener: emitter.removeListener.bind(emitter),
      kill,
      exit,
    } as unknown as ShutdownProcess;

    const unregister = registerGracefulShutdown({
      process: fakeProcess,
      httpServer: { listening: false, close: vi.fn() },
      drains: [
        async () => {
          events.push("drain.start");
          await new Promise<void>((resolve) => {
            releaseDrain = resolve;
          });
          events.push("drain.done");
        },
      ],
      closeApp: async () => {
        events.push("app.close");
      },
    });

    emitter.emit("SIGTERM");
    emitter.emit("SIGINT");
    await vi.waitFor(() => expect(events).toContain("drain.start"));
    expect(events).toEqual(["drain.start"]);

    releaseDrain();
    await vi.waitFor(() => expect(kill).toHaveBeenCalledWith(4321, "SIGTERM"));

    expect(exit).not.toHaveBeenCalled();
    expect(events).toEqual(["drain.start", "drain.done", "app.close"]);
    expect(emitter.listenerCount("SIGTERM")).toBe(0);
    expect(emitter.listenerCount("SIGINT")).toBe(0);
    expect(logSpy).toHaveBeenCalledWith(
      expect.stringContaining("收到 SIGTERM"),
    );

    unregister();
  });

  it("关闭失败时记录错误并以非零码退出", async () => {
    const logSpy = vi
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
    const errorSpy = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    const emitter = new EventEmitter();
    const kill = vi.fn(() => true);
    const exit = vi.fn();
    const fakeProcess = {
      pid: 4321,
      on: emitter.on.bind(emitter),
      removeListener: emitter.removeListener.bind(emitter),
      kill,
      exit,
    } as unknown as ShutdownProcess;

    registerGracefulShutdown({
      process: fakeProcess,
      httpServer: { listening: false, close: vi.fn() },
      drains: [
        async () => {
          throw new Error("drain failed");
        },
      ],
      closeApp: async () => undefined,
    });

    emitter.emit("SIGTERM");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1));

    expect(kill).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(
      "优雅关闭失败",
      expect.stringContaining("drain failed"),
    );
    expect(logSpy).toHaveBeenCalled();
  });
});

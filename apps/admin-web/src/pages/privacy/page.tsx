/**
 * @file 隐私政策页
 *
 * 公开页面（无需登录），说明本系统收集哪些字段、为什么收集、保留多久、
 * 与谁共享，以及用户如何行使权利。字段清单需与数据库模型和日志保留策略对账：
 * - 账号字段：packages/database/prisma/schema.prisma 的 sys_user
 * - 登录/操作日志：sys_login_info、sys_operation_log（默认保留 LOG_RETENTION_DAYS=180 天）
 * - 同意记录：sys_privacy_consent（用户、政策版本、时间、IP、UA）
 */

import { useEffect } from "react";
import { Link } from "react-router-dom";
import {
  PRIVACY_POLICY_UPDATED_AT,
  PRIVACY_POLICY_VERSION,
} from "@uniplate/contracts/client";
import { ThemeToggle } from "@/components/theme-toggle";
import { APP_CONFIG } from "@/config/app-config";

/** 字段用途与保留期清单：页面渲染与后续对账都以此为准 */
const DATA_INVENTORY = [
  {
    category: "账号资料",
    fields: "用户名、昵称、邮箱、手机号、头像、部门、角色",
    purpose: "身份识别、登录、权限控制、必要的业务通知与展示",
    retention: "账号存续期间；账号注销后标记删除，并按部署方备份周期清理",
    shared: "不共享",
  },
  {
    category: "认证凭据",
    fields: "密码哈希（bcrypt）、刷新令牌哈希、认证版本",
    purpose: "验证身份、维持单会话登录、改密或停用后立即失效旧会话",
    retention: "账号存续期间；刷新令牌哈希在下次登录或登出时被覆盖",
    shared: "不共享",
  },
  {
    category: "登录日志",
    fields:
      "用户名、IP 地址、登录地点、浏览器、操作系统、登录状态、User-Agent、登录时间",
    purpose: "安全审计、异常登录排查、账号锁定与合规留痕",
    retention:
      "在线日志默认 180 天（LOG_RETENTION_DAYS），到期归档；归档数据期限由部署方配置",
    shared: "IP 归属地查询（仅在部署方配置时）",
  },
  {
    category: "操作日志",
    fields: "操作人、模块、请求路径、HTTP 方法、IP、耗时、结果状态、User-Agent",
    purpose: "审计追责、故障排查、安全事件复盘",
    retention:
      "在线日志默认 180 天（LOG_RETENTION_DAYS），到期归档；归档数据期限由部署方配置",
    shared: "不共享",
  },
  {
    category: "隐私同意记录",
    fields: "用户 ID、政策版本、同意时间、IP 地址、User-Agent",
    purpose: "证明用户同意过哪个版本的政策，满足合规留痕要求",
    retention: "账号存续期间；撤回同意后仍保留此前已发生同意的记录",
    shared: "不共享",
  },
  {
    category: "Cookie 与本地存储",
    fields:
      "refresh_token（httpOnly Cookie，7 天）、csrf_token（双重提交 Cookie）",
    purpose: "保持登录、防止跨站请求伪造",
    retention: "刷新令牌最长 7 天，登出或再次登录即失效",
    shared: "不共享",
  },
] as const;

export default function PrivacyPolicyPage() {
  useEffect(() => {
    document.title = `隐私政策 · ${APP_CONFIG.meta.title}`;
  }, []);

  return (
    <div className="min-h-dvh bg-background">
      <header className="sticky top-0 z-10 border-b border-border bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4">
          <Link
            to="/auth/login"
            className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
          >
            ← 返回登录
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-8 px-4 py-10">
        <div className="space-y-2">
          <h1 className="font-semibold text-3xl tracking-tight">隐私政策</h1>
          <p className="text-sm text-muted-foreground">
            版本 {PRIVACY_POLICY_VERSION} · 更新于 {PRIVACY_POLICY_UPDATED_AT}
          </p>
          <p className="text-muted-foreground">
            {APP_CONFIG.name} 是由部署方自行运营的管理系统。本政策说明系统在
            登录与使用过程中处理哪些个人信息、处理目的、保存期限和共享情况。
            具体部署方可能补充其运营主体与联系方式，补充内容优先于本页。
          </p>
        </div>

        <section className="space-y-3">
          <h2 className="font-semibold text-xl">1. 我们收集哪些信息</h2>
          <p className="text-muted-foreground">
            系统只收集提供账号、认证、审计与合规留痕所必需的信息，不接入广告
            或用户行为分析 SDK，也不进行跨站跟踪。
          </p>
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[720px] text-left text-sm">
              <thead className="bg-muted/50 text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">类别</th>
                  <th className="px-4 py-3 font-medium">字段</th>
                  <th className="px-4 py-3 font-medium">用途</th>
                  <th className="px-4 py-3 font-medium">保留期</th>
                  <th className="px-4 py-3 font-medium">共享</th>
                </tr>
              </thead>
              <tbody>
                {DATA_INVENTORY.map((row) => (
                  <tr
                    key={row.category}
                    className="border-t border-border align-top"
                  >
                    <td className="px-4 py-3 font-medium whitespace-nowrap">
                      {row.category}
                    </td>
                    <td className="px-4 py-3">{row.fields}</td>
                    <td className="px-4 py-3">{row.purpose}</td>
                    <td className="px-4 py-3">{row.retention}</td>
                    <td className="px-4 py-3">{row.shared}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="space-y-3">
          <h2 className="font-semibold text-xl">2. 第三方共享</h2>
          <ul className="list-disc space-y-2 pl-5 text-muted-foreground">
            <li>
              <span className="font-medium text-foreground">
                IP 归属地查询：
              </span>
              仅当部署方配置了 <code>IP_GEO_API_URL</code>{" "}
              时，公网登录会把客户端 IP
              地址发送给该服务查询登录地点，结果写入登录日志。未配置时不发生
              任何外部请求。
            </li>
            <li>
              <span className="font-medium text-foreground">
                基础设施服务商：
              </span>
              数据库、缓存与托管服务由部署方选择的云或机房服务商提供，仅在提供
              服务所必需的范围内受托处理数据。
            </li>
            <li>
              <span className="font-medium text-foreground">不售卖数据：</span>
              我们不会出售个人信息，也不会向广告商共享。
            </li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="font-semibold text-xl">3. 数据安全</h2>
          <p className="text-muted-foreground">
            密码使用 bcrypt 单向哈希保存，无法还原明文；访问令牌短期有效，
            刷新令牌只保存哈希并放在 httpOnly Cookie 中；刷新请求使用 CSRF
            双重提交校验；接口按角色与数据权限最小化授权，并对敏感操作记录审计日志。
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-semibold text-xl">4. 同意的记录与撤回</h2>
          <p className="text-muted-foreground">
            成功登录即表示您同意当前版本的隐私政策。系统会把用户、政策版本、
            同意时间、IP 地址与 User-Agent 写入同意记录；同一版本只记录一次，
            政策版本升级后再次登录会追加新记录。
          </p>
          <p className="text-muted-foreground">
            您可以随时撤回同意：退出登录后停止使用，或联系部署方管理员删除账号。
            撤回不影响撤回前已进行的处理，也不影响依法必须保留的审计与同意留痕。
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-semibold text-xl">5. 您的权利</h2>
          <p className="text-muted-foreground">
            您可以请求访问、更正、删除您的个人信息，获取数据副本，或撤回同意。
            请通过您所在组织指定的管理员或隐私联系人提出请求；部署方应在适用法律
            规定的期限内答复。若对处理结果有异议，可向当地个人信息保护监管机构投诉。
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-semibold text-xl">6. 政策更新</h2>
          <p className="text-muted-foreground">
            政策发生实质变更时，我们会更新版本号与更新日期，并在下一次登录时
            重新记录同意。版本号由前后端共享的契约常量维护，避免页面文案与同意
            记录不一致。
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="font-semibold text-xl">7. 未成年人</h2>
          <p className="text-muted-foreground">
            本系统面向组织内部管理人员，不面向未成年人。若部署方允许未成年人
            使用，应由其监护人同意并监督。
          </p>
        </section>
      </main>

      <footer className="border-t border-border px-4 py-6 text-center text-xs text-muted-foreground">
        {APP_CONFIG.copyright}
      </footer>
    </div>
  );
}

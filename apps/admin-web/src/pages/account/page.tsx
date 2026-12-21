/**
 * @file 账户设置页
 *
 * 提供两项个人数据权利入口：
 * - 导出个人数据：下载账号资料、角色、登录与操作记录
 * - 注销账号：密码二次确认后匿名化账号并退出登录
 */

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Download, ShieldAlert, UserRound } from "lucide-react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { getErrorMessage, logError } from "@/lib/api-error";
import { broadcastLogout } from "@/lib/auth-channel";
import { deleteAccount, exportAccountData } from "@/services/auth";
import { useAuthStore } from "@/stores/auth/auth-provider";

export default function Page() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const [exporting, setExporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);

  /** 导出并下载个人数据文件 */
  const handleExport = async () => {
    setExporting(true);
    try {
      const data = await exportAccountData();
      const blob = new Blob([JSON.stringify(data, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `account-data-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      // 立即 revoke 在部分浏览器会取消下载，等本轮事件循环结束后再释放
      setTimeout(() => URL.revokeObjectURL(url), 0);
      toast.success("个人数据已导出");
    } catch (error) {
      logError("导出个人数据失败", error);
      toast.error(getErrorMessage(error, "导出个人数据失败"));
    } finally {
      setExporting(false);
    }
  };

  /** 注销账号并清除本地会话 */
  const handleDelete = async () => {
    setDeleting(true);
    try {
      await deleteAccount(password);
      toast.success("账号已注销");
      broadcastLogout();
      clearAuth();
      setDialogOpen(false);
      void navigate("/auth/login", { replace: true });
    } catch (error) {
      logError("注销账号失败", error);
      toast.error(getErrorMessage(error, "注销账号失败"));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="space-y-1">
        <h1 className="font-semibold text-2xl tracking-tight">账户设置</h1>
        <p className="text-muted-foreground text-sm">管理你的个人数据与账号</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <UserRound className="size-4" />
            账号资料
          </CardTitle>
          <CardDescription>当前登录账号的基本信息</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <span className="text-muted-foreground">用户名：</span>
            {user?.username ?? "-"}
          </div>
          <div>
            <span className="text-muted-foreground">昵称：</span>
            {user?.nickname ?? "-"}
          </div>
          <div>
            <span className="text-muted-foreground">邮箱：</span>
            {user?.email || "-"}
          </div>
          <div>
            <span className="text-muted-foreground">角色：</span>
            {user?.roleNames?.join("、") || user?.roles?.join("、") || "-"}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Download className="size-4" />
            导出个人数据
          </CardTitle>
          <CardDescription>
            下载账号资料、角色关联、登录记录与操作记录（JSON 格式）。
            密码和令牌等认证凭据不会导出。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button
            onClick={() => {
              void handleExport();
            }}
            disabled={exporting}
          >
            {exporting ? "正在导出..." : "导出我的数据"}
          </Button>
        </CardContent>
      </Card>

      <Card className="border-destructive/40">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive">
            <ShieldAlert className="size-4" />
            注销账号
          </CardTitle>
          <CardDescription>
            注销后账号资料会被匿名化、角色关联会被删除，所有会话立即失效，
            且无法恢复。超级管理员账号不能自助注销。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AlertDialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <AlertDialogTrigger asChild>
              <Button variant="destructive">注销账号</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>确认注销账号？</AlertDialogTitle>
                <AlertDialogDescription>
                  此操作不可撤销。请输入当前密码以确认是你本人操作。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="delete-account-password">
                    当前密码
                  </FieldLabel>
                  <Input
                    id="delete-account-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                  />
                </Field>
              </FieldGroup>
              <AlertDialogFooter>
                <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
                <Button
                  variant="destructive"
                  onClick={() => {
                    void handleDelete();
                  }}
                  disabled={deleting || password.length === 0}
                >
                  {deleting ? "正在注销..." : "确认注销"}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </CardContent>
      </Card>

      <Separator />
      <p className="text-muted-foreground text-xs">
        如需删除安全审计日志中的记录，请联系管理员按日志保留策略处理。
      </p>
    </div>
  );
}

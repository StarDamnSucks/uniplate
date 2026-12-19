import { Button } from "@/components/ui/button";
import { useNavigate } from "react-router-dom";

/**
 * 404 页面
 *
 * 当用户访问不存在的路由时展示。
 * 提供返回首页的入口，避免无声重定向导致用户困惑。
 */
export default function NotFoundPage() {
  const navigate = useNavigate();

  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-6 p-8 text-center">
      <div className="space-y-2">
        <h1 className="text-6xl font-bold tracking-tighter">404</h1>
        <p className="text-muted-foreground text-xl">页面未找到</p>
        <p className="text-muted-foreground max-w-sm">
          您访问的页面不存在或已被移除。请检查地址是否正确，或返回首页。
        </p>
      </div>
      <div className="flex gap-3">
        <Button
          variant="outline"
          onClick={() => {
            void navigate(-1);
          }}
        >
          返回上一页
        </Button>
        <Button
          onClick={() => {
            void navigate("/dashboard/default");
          }}
        >
          返回首页
        </Button>
      </div>
    </div>
  );
}

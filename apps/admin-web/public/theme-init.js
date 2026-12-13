// 主题防闪烁脚本 - 在页面渲染前应用主题和布局偏好
// 偏好存储为独立 cookie（参考 preferences-storage.ts），此处逐 cookie 读取
(function () {
  try {
    function getCookie(name) {
      var pairs = document.cookie ? document.cookie.split("; ") : [];
      for (var i = 0; i < pairs.length; i++) {
        var index = pairs[i].indexOf("=");
        if (index === -1) continue;
        if (pairs[i].slice(0, index) === name) {
          return decodeURIComponent(pairs[i].slice(index + 1));
        }
      }
      return null;
    }

    var root = document.documentElement;

    // 旧版主题预设与布局偏好已下线，清掉残留 cookie 并固定为默认值
    [
      "theme_preset",
      "font",
      "content_layout",
      "navbar_style",
      "sidebar_variant",
      "sidebar_collapsible",
    ].forEach(function (name) {
      document.cookie = name + "=; Max-Age=0; path=/";
    });

    // 读取配置
    var rawMode = getCookie("theme_mode") || "light";
    var mode =
      rawMode === "dark" || rawMode === "light" || rawMode === "system"
        ? rawMode
        : "light";
    var resolvedMode =
      mode === "system"
        ? window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light"
        : mode;

    // 应用到 html 元素
    root.classList.toggle("dark", resolvedMode === "dark");
    root.style.colorScheme = resolvedMode === "dark" ? "dark" : "light";
    root.setAttribute("data-theme-mode", mode);
  } catch {
    /* 忽略隐私模式等异常 */
  }
})();

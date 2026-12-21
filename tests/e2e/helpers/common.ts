/**
 * @file 通用测试辅助函数
 *
 * 提取所有测试文件中重复出现的模式，减少样板代码，提高测试可维护性。
 */
import { type Locator, type Page, expect } from "@playwright/test";

/**
 * 生成带时间戳的唯一标识，用于测试数据命名
 *
 * @example
 * ```ts
 * uniqueId("user") // => "user_1712345678901"
 * uniqueId("role") // => "role_1712345678902"
 * ```
 */
export function uniqueId(prefix = "e2e"): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export async function waitForApiResponse(
  page: Page,
  urlPattern: string,
  timeout = 20_000,
  options: { allowErrors?: boolean; optional?: boolean } = {},
): Promise<void> {
  const { allowErrors = false, optional = false } = options;

  try {
    const response = await page.waitForResponse(
      (resp) => resp.url().includes(urlPattern),
      { timeout },
    );

    // 如果不允许错误响应，检查状态码
    if (!allowErrors && response.status() >= 400) {
      const url = response.url();
      const status = response.status();
      let body = "";
      try {
        body = await response.text();
      } catch {
        body = "(读取响应体失败)";
      }
      throw new Error(
        `API 请求失败: ${url}\n状态码: ${status}\n响应体: ${body.slice(0, 200)}`,
      );
    }
  } catch (error) {
    // 如果是可选的且是超时错误，静默返回
    if (optional && error instanceof Error && error.message.includes("Timeout")) {
      return;
    }
    throw error;
  }
}

/**
 * 在用户列表搜索框输入关键字，并等待本次搜索真正落定
 *
 * 搜索输入有 300ms 防抖，且 `waitForApiResponse` 可能命中上一个在途请求
 * （例如创建用户后的列表刷新）；只等任意响应就操作表格时，随后的参数更新
 * 会触发 `resetRowSelection()`，把刚勾选的行或打开的菜单清掉（#400、#405）。
 *
 * 因此这里按关键字匹配本次搜索请求，并在响应后等表格 loading 结束。
 *
 * @param page Playwright Page
 * @param keyword 搜索关键字（用户名/昵称）
 */
export async function searchUsers(page: Page, keyword: string): Promise<void> {
  const searchResponse = waitForApiResponse(
    page,
    `keyword=${encodeURIComponent(keyword)}`,
  );
  await page.getByPlaceholder("搜索用户名/昵称...").fill(keyword);
  await searchResponse;
  // 响应到达后 React 还要重渲染；DataTable 用 aria-busy 暴露 loading 状态。
  await expect(
    page.getByRole("main").locator('[aria-busy="true"]'),
  ).toHaveCount(0);
}

/**
 * 点击指定元素后等待匹配的 API 响应
 *
 * 与 `waitForApiResponse` 不同，此函数在 **点击前** 注册响应监听器，
 * 避免 API 响应过快时 listener 来不及注册导致的竞态条件。
 *
 * @param page Playwright Page 实例
 * @param trigger - 要点击的元素定位器
 * @param urlPattern URL 包含的字符串片段
 * @param options 可选：clickTimeout（点击超时，默认 15_000）
 * @example
 * ```ts
 * await clickAndWaitForApi(page, refreshBtn, "/sys-users");
 * await clickAndWaitForApi(page, page.getByRole("option", { name: "20" }), "/sys-users");
 * ```
 */
export async function clickAndWaitForApi(
  page: Page,
  trigger: ReturnType<typeof page.locator>,
  urlPattern: string,
  options: { clickTimeout?: number } = {},
): Promise<void> {
  const { clickTimeout } = options;
  // 在点击前注册响应监听器
  const responsePromise = page.waitForResponse(
    (resp) => resp.url().includes(urlPattern) && resp.status() >= 200 && resp.status() < 300,
    { timeout: 20_000 },
  );
  await trigger.click({
    ...(clickTimeout !== undefined ? { timeout: clickTimeout } : {}),
  });
  await responsePromise;
}

/**
 * 在搜索框输入文本并等待 API 响应
 *
 * @param page Playwright Page 实例
 * @param placeholder 搜索框的 placeholder 文本
 * @param text 要搜索的文本
 * @param urlPattern API URL 包含的字符串片段
 */
export async function searchAndWait(
  page: Page,
  placeholder: string,
  text: string,
  urlPattern: string,
): Promise<void> {
  const searchInput = page.getByPlaceholder(placeholder);
  // 先注册响应监听再输入：快速响应会在 fill 返回前到达，
  // 后注册会错过该响应并等下一次匹配请求。
  const responsePromise = waitForApiResponse(page, urlPattern);
  await searchInput.fill(text);
  await expect(searchInput).toHaveValue(text);
  await responsePromise;
}

export async function submitAndExpectSuccess(
  page: Page,
  buttonName: string | RegExp,
  urlPattern: string,
  toastText: string | RegExp,
  method: "POST" | "PATCH" | "DELETE" = "POST",
  timeout = 20_000,
): Promise<void> {
  const responsePromise = page.waitForResponse(
    (resp) =>
      resp.request().method() === method && resp.url().includes(urlPattern),
    { timeout },
  );

  await page.getByRole("button", { name: buttonName }).click();

  const response = await responsePromise;
  if (response.status() >= 400) {
    let body = "";
    try {
      body = await response.text();
    } catch {
      body = "(读取响应体失败)";
    }
    throw new Error(
      `API 请求失败: ${method} ${response.url()}\n状态码: ${response.status()}\n响应体: ${body.slice(0, 500)}`,
    );
  }

  // 可能同时存在多条 toast（如创建成功后紧接着刷新），取第一条即可
  await expect(
    page.getByRole("listitem").filter({ hasText: toastText }).first(),
  ).toBeVisible({ timeout });
}

/**
 * 点击下拉菜单中的菜单项
 *
 * Radix UI DropdownMenu 有动画效果，直接点击可能导致 "element is not stable" 错误。
 * 此函数会等待动画完成后再点击。
 *
 * @param page Playwright Page 实例
 * @param menuItemName - 菜单项名称
 * @param options - 可选配置
 * @param options.timeout - 超时时间（默认 5000ms）
 */
export async function clickDropdownMenuItem(
  page: Page,
  menuItemName: string | RegExp,
  options: { timeout?: number } = {},
): Promise<void> {
  const { timeout = 10_000 } = options;

  // 等待菜单项出现后立即点击；force 已绕过动画稳定性检查，
  // 额外等待反而可能给表格刷新留出关闭菜单的时间窗口。
  const menuItem = page.getByRole("menuitem", { name: menuItemName });
  await menuItem.waitFor({ state: "visible", timeout });
  await menuItem.click({ force: true });
}

/**
 * 打开某个触发器对应的菜单并点击菜单项
 *
 * 如果表格刷新导致菜单关闭，会重试点击触发器。
 */
export async function openMenuAction(
  page: Page,
  trigger: Locator,
  menuItemName: string,
): Promise<void> {
  const item = page.getByRole("menuitem", { name: menuItemName });

  await expect(async () => {
    if (!(await item.isVisible().catch(() => false))) {
      await trigger.click();
    }
    await expect(item).toBeVisible({ timeout: 2_000 });
    // 短超时让菜单在点击前被表格刷新关闭时尽快抛出，交给 toPass 重新打开
    await item.click({ force: true, timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

/**
 * 打开表格行的操作菜单并点击指定菜单项
 *
 * 先等待行出现，再点击操作按钮；如果表格刷新导致菜单关闭，会重试打开。
 *
 * @param page - Playwright Page
 * @param rowText - 用于定位行的文本（通常是唯一用户名）
 * @param menuItemName - 菜单项名称（如“编辑用户”）
 */
export async function openRowActions(
  page: Page,
  rowText: string,
  menuItemName: string,
): Promise<void> {
  const row = page
    .locator('[data-slot="table-body"] [data-slot="table-row"]')
    .filter({ hasText: rowText })
    .first();
  await expect(row).toBeVisible({ timeout: 20_000 });

  await openMenuAction(
    page,
    row.getByRole("button", { name: /的操作$/ }),
    menuItemName,
  );
}

export async function selectRole(
  page: Page,
  roleName: string,
): Promise<void> {
  // 点击角色选择器触发按钮
  // 前端使用 role="combobox"，文本为 "请选择角色" 或 "X 个角色"
  const trigger = page.locator('button[role="combobox"]').filter({
    hasText: /请选择角色|个角色/,
  });
  await trigger.click({ timeout: 20_000 });

  // 使用 web-first 等待，不依赖固定延迟
  const popover = page.locator('[data-slot="popover-content"]');
  await expect(popover).toBeVisible();

  const searchInput = page.getByPlaceholder("搜索角色...");
  if (await searchInput.isVisible().catch(() => false)) {
    await searchInput.fill(roleName);
  }

  const option = page.getByRole("option", { name: roleName });
  await expect(option).toBeVisible();
  await option.click();

  await page.keyboard.press("Escape");
}

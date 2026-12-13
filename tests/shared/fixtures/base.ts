/**
 * @file 共享 Playwright fixture 入口
 *
 * 跨套件（security/accessibility/visual/performance）从这里导入，
 * 不再直接依赖 `tests/e2e/fixtures` 的内部路径。
 */
export * from "../../e2e/fixtures/base";

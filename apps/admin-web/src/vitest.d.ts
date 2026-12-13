/**
 * @file Vitest 类型增强
 *
 * 为 TypeScript 语言服务提供 @testing-library/jest-dom 的匹配器类型，
 * 使 toBeInTheDocument()、toBeDisabled() 等在 .test.tsx 文件中可被识别。
 *
 * @testing-library/jest-dom/vitest 已在 test/setup.ts 中全局导入，
 * 但 tsconfig.json 未显式包含其类型声明，语言服务无法自动发现。
 * 此文件作为显式的类型引用解决编辑器中的 TS 报错。
 */
import "@testing-library/jest-dom/vitest";

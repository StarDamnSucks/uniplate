/**
 * @file 从 tsconfig 的 paths 派生 Vite/Vitest 别名
 *
 * 路径别名只在各 app 的 tsconfig.json 中声明，构建、测试与类型检查共用同一份映射，
 * 避免 Vite/Vitest 配置各自维护一份后与类型检查解析不一致。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * 读取 tsconfig 的 paths 并转换为 Vite/Vitest 的 alias 映射
 *
 * 仅支持仓库使用的尾部通配符映射（如 `@/*` -> `./src/*`），保证单个别名
 * 映射到单个目录；不支持的写法直接抛错，避免构建时静默跳过别名。
 *
 * @param {string | URL} tsconfigPath - tsconfig 文件路径或 file URL
 * @returns {Record<string, string>} 别名前缀到绝对目录的映射
 */
export function loadTsconfigAliases(tsconfigPath) {
  const configPath =
    tsconfigPath instanceof URL
      ? fileURLToPath(tsconfigPath)
      : path.resolve(tsconfigPath);
  const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
  if (readResult.error) {
    throw new Error(
      `无法读取 tsconfig ${configPath}: ${ts.flattenDiagnosticMessageText(
        readResult.error.messageText,
        "\n",
      )}`,
    );
  }

  const parsed = ts.parseJsonConfigFileContent(
    readResult.config,
    ts.sys,
    path.dirname(configPath),
    undefined,
    configPath,
  );
  const baseUrl = parsed.options.baseUrl ?? path.dirname(configPath);
  const aliases = {};

  for (const [pattern, targets] of Object.entries(parsed.options.paths ?? {})) {
    if (
      !pattern.endsWith("/*") ||
      targets.length !== 1 ||
      !targets[0].endsWith("/*")
    ) {
      throw new Error(
        `不支持的 tsconfig paths 映射 ${pattern} -> ${JSON.stringify(
          targets,
        )}，只允许单个目录的尾部通配符映射`,
      );
    }
    aliases[pattern.slice(0, -2)] = path.resolve(
      baseUrl,
      targets[0].slice(0, -2),
    );
  }

  return aliases;
}

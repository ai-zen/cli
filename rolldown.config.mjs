import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { defineConfig } from "rolldown";

const require = createRequire(import.meta.url);
const versionOf = (spec) => JSON.parse(readFileSync(require.resolve(spec), "utf-8")).version;

/**
 * 三个版本号 + 宿主的版本范围在**构建时**定死。
 *
 * 产物里 `version.ts` 被 hoist 进 `dist/chunks/`，`createRequire(import.meta.url)` 之后
 * `../package.json` 不再指向包根；而 `@ai-zen/agents-sdk` / `-core` 打包后根本不在
 * 消费者机器上。构建时读一次、替换成字面量，比运行期解析更准也更简单。
 *
 * `__HOST_VERSION__` 是 SDK 那一侧 `hostVersion()` 读的那一格（`packages/sdk/src/host/version.ts`
 * 只 `declare const` 之后直接读，没有 `typeof` 兜底）：不定义它，运行期会抛一句
 * `__HOST_VERSION__ is not defined`，而那一句会整句上屏（拉起那一屏把它当「真原因」写出来）。
 * 它只在「盘上有升级 pin」那一支被叫（`ensureHost` 的 `launchPlan` 拿 pin 上那一版与本地这一版
 * 比），所以没有 pin 的时候看不出漏了这一格。
 *
 * `__AGENTS_HOST_RANGE__` 是**宿主那一版**的 semver range（PRD L14）：CLI **声明**宿主的
 * semver range、**不装**它，运行期把这个 range 交给 `npx`，由 npx 解析成「满足范围的最新版」
 * （升级因此是「重新拉起一次」就够，F-E3）。
 *
 * 它现在**不再**等于 `devDependencies` 里那一条的字面量：开发时那条是 `link:../agents/packages/host`
 * （类型与实现取自本地宿主仓，`@ai-zen/agents-host` 因此不是发布版），而 `npx` 只认 semver
 * range。两者的含义本来就不同 —— 前者说「我照哪一份源码编译」，后者说「线上该拉哪一版」。
 * 所以这里把路径式的那条归一成「那个包自己的版本」加上限：`^<version>`。
 */
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8"));

/**
 * 一个 `link:` / `file:` / `workspace:` 依赖 → 它指向的那份包自己的版本范围。
 *
 * npx 不认识路径式依赖；而「开发时对着哪一份、线上该拉哪一版」这两件事本来就该分开写。
 */
function hostRangeOf(spec, fallbackPath) {
  if (/^[\^~]?\d/.test(spec)) return spec;
  const target = spec.replace(/^(link|file|workspace):/, "");
  const base = new URL("./", import.meta.url);
  const pkgPath = new URL(`${target}/package.json`, base);
  const linked = JSON.parse(readFileSync(pkgPath, "utf-8"));
  if (typeof linked.version !== "string" || linked.version.length === 0) {
    throw new Error(`读不出宿主版本（${fallbackPath}）：npx 要一个 semver range`);
  }
  return `^${linked.version}`;
}

const define = {
  __CLI_VERSION__: JSON.stringify(pkg.version),
  __SDK_VERSION__: JSON.stringify(versionOf("@ai-zen/agents-sdk/package.json")),
  __CORE_VERSION__: JSON.stringify(versionOf("@ai-zen/agents-core/package.json")),
  __HOST_VERSION__: JSON.stringify(versionOf("@ai-zen/agents-host/package.json")),
  __AGENTS_HOST_RANGE__: JSON.stringify(
    hostRangeOf(pkg.devDependencies["@ai-zen/agents-host"], "@ai-zen/agents-host"),
  ),
};

/**
 * CLI 打包配置。
 *
 * ## 为什么从 `tsc` 改成打包
 *
 * `@ai-zen/agents-sdk` / `@ai-zen/agents-host` 在运行期本来就不该由消费者安装 —— 两者都该被
 * **内联**进产物（v4 之前还有一份私有的 `@ai-zen/agents-client` 也是这个理由，那一格已经删了：
 * 连接层搬进了 SDK 的 `server-client` 子路径）。`tsc` 只逐文件转译，做不到；换成打包顺带把没用到的
 * 模块摇掉：`@ai-zen/agents-sdk` 的 barrel 里挂着 `openai`（20 MB）与 MCP SDK，而这一层只用到
 * `server-client` 与 `host` 两个子路径里的几个纯函数。
 *
 * ## 为什么 `moduleSideEffects: false`
 *
 * `@ai-zen/*` 都是本仓自己的库，模块级没有副作用（没有注册全局、没有 patched
 * console）。不开这个开关，打包器会按「万一有副作用」保守保留 —— 于是 sdk 的 barrel
 * 整个进来，摇树等于没摇。
 */
export default defineConfig({
  /**
   * 今天只有一个入口：`src/index.ts`，`package.json` 的 `bin`（`ai` / `aiz` / `zen`）指的就是它。
   *
   * 参数分派（`-p` / `--help`）与 stdio 那一档都在这个入口里面（`src/stdio.ts` 是它的实现，不是一个
   * 单独的入口）：那一路要能被 `cat 文件 | ai -p "…"` 直接用，而管道后面接的第一个东西就是这条命令
   * 自己。TUI 那一档在后面的笔里接到同一处；`/` 命令与会话那一层是它们共用的块。补入口的时候一并
   * 看 `check:imports` 那一行：它按产物里的入口名逐个查。
   */
  input: {
    index: "src/index.ts",
  },
  platform: "node",
  transform: { define },
  // 运行期依赖：这些真的要在宿主机器上存在（React / Ink 不内联 —— 内联它们得自带
  // 一份 reconciler，收益远小于风险）
  external: [
    "ink",
    "react",
    "react/jsx-runtime",
    "react/jsx-dev-runtime",
    "highlight.js",
    "lowlight",
    "string-width",
  ],
  treeshake: {
    moduleSideEffects: false,
  },
  output: {
    dir: "dist",
    format: "esm",
    entryFileNames: "[name].js",
    chunkFileNames: "chunks/[name]-[hash].js",
    sourcemap: true,
  },
});

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { defineConfig } from "rolldown";

const require = createRequire(import.meta.url);
const versionOf = (spec) => JSON.parse(readFileSync(require.resolve(spec), "utf-8")).version;

// 版本号与宿主 range 要在构建时定死：dist/chunks 里的 createRequire("../package.json") 指不回包根，SDK 也不在消费者机器上。
// __HOST_VERSION__ 必须定义：SDK 那边是裸 declare 直接读，缺了运行期抛 "__HOST_VERSION__ is not defined"。
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8"));

// npx 只认 semver range，而开发期这条依赖是 link:../agents/packages/host：取那个包自己的版本，加成 ^<version>。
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

// 必须打包（不是 tsc）：@ai-zen/agents-sdk 的 barrel 挂着 openai 等大依赖，打包才能摇掉用不到的那部分。
export default defineConfig({
  input: {
    index: "src/index.ts",
  },
  platform: "node",
  transform: { define },
  // 运行期依赖：React / Ink 不内联（内联要自带一份 reconciler）。
  external: [
    "ink",
    "react",
    "react/jsx-runtime",
    "react/jsx-dev-runtime",
    "highlight.js",
    "lowlight",
    "string-width",
  ],
  // @ai-zen/* 模块级没有副作用；不开这个开关，打包器会把整个 barrel 保守留下，摇树等于没摇。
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

# 怎么开发这一仓

给要改这个仓的人：怎么搭、怎么验、东西在哪儿。只讲动手的事；「为什么这么分」在
[`TRD.md`](TRD.md)，文档地图在 [`LEDGER.md`](LEDGER.md)。

## 前置

- 同级目录必须有 `agents` 仓：依赖是 `link:../agents/{core,sdk,host}`，宿主入口与版本 range 都从那里来。
- Node 24 或更新（README 的要求；`package.json` 未写 `engines` 字段）。构建与开发循环里用到 `pnpm`（编 agents 侧）。
- 先把 agents 仓编出来（至少 `@ai-zen/agents-host` 的 dist），`hostEntry()` 才解析得到。

## 常用命令

以 `package.json` 的 scripts 为准：

```console
$ npm run build        # rolldown 打包 dist/index.js（prebuild 先清 dist）
$ npm run dev          # 编 agents-host → 编本仓 → 起本机宿主 → 跑 dist（r 重启宿主，q 退出）
$ npm start            # build 后跑 dist/index.js
$ npm test             # pretest 的 tsc --noEmit（含测试）+ vitest run（单元册）
$ npm run test:e2e     # tsc + build + 单独跑 src/__tests__/e2e.test.ts（真宿主 + 假 LLM）
$ npm run test:all     # tsc + 格式检查 + 单元册 + build + check:imports + e2e
$ npm run check:imports # 对 dist 的 import 图查禁用依赖
$ npm run format / format:check   # prettier
$ npm run scan:secrets # 密钥扫描（pre-commit 钩子也走它）
$ npm run guard:i18n     # i18n 守卫（词典键覆盖与占位符一致、生产源码裸中文白名单）
```

- 单元册是**单进程不隔离**（`vitest.config.ts`：`fileParallelism: false`、`isolate: false`、60 秒超时）：用例改过的模块级状态（语言、`AI_ZEN_DIR`、`applyCliEnv`、主题）必须自己还原（主题用 `beforeEach(resetTheme)`），别用 `vi.mock`；也别同时跑两套 vitest。
- e2e 需要先 `npm run build`（它跑的是 `dist/index.js`），并要求 `@ai-zen/agents-host` 已有 dist。
- 发布走 `pnpm publish`（`prepublishOnly` 串 check-publish、密钥扫描与 `test:all`；`scripts/check-publish.mjs` 会拦 npm 发布）。

## 代码在哪儿

模块地图在 [`TRD.md`](TRD.md) 第二节。改哪类东西落在哪儿：

| 要做的事 | 落点 |
|---|---|
| 加 / 改命令 | `src/commands/registry.ts` 登记元数据 → 在对应域文件（`session.ts` / `model.ts` / `host.ts` / `ui.ts`）加 handler 并在该文件的命令表（`xxxCommands`）登记（`handlers.ts` 只汇总成 `HANDLERS`）→ `src/i18n/{zh,en}.ts` 与 `*-wizard.ts` 补 `cmd.<名>.*` 文案（`src/i18n/dict-guard.test.ts` 会点名缺键与死键）→ 需要时在 `registry.ts` 的条目上加 `sessionless`（会话不在也能用）/ `needsIdle` / `blocksInput` 字段，或挂进 `MODULE_OF` 模块过滤。handler 只从 `src/commands/context.ts` 的 `ChatCommandHost`（`CommandSessionHost` / `CommandUiHost` / `CommandFlowHost` / `CommandHostFacts` 组合）取依赖；测试按组构造 host，命令层不静态依赖 `src/tui/`（主题与 ↑ 历史在根级 `src/theme.ts` / `src/chat-history.ts`） |
| 加 / 改配置中心步骤 | `src/tui/config-wizard/types.ts` 加 `WizardStep` → `wizard.tsx` 的 `STEP_RENDERERS` 表登记该 kind 的渲染器（`Record<WizardStep["kind"], StepRenderer>` 全量强制）→ `engine.ts` 加 writer（宿主 tRPC 调用）→ 字段按实体加到 `fields-{endpoint,model,mcp,agent}.ts`（`fields.ts` 只做组装，公共字段在 `fields-kit.ts`）→ 屏幕壳复用 `src/tui/frame.tsx`（`WizardFrame` / `ListScreenFrame`）/ `src/tui/prompt.tsx` / `src/tui/list.tsx`（`ListStep` 与 `SettingChoice*` 类型）；`config-wizard/{detail,kv-editor,menu,prompt-editor}.tsx` 均以 `ListScreenFrame` 为壳；`screens/settings.tsx` 不再反向依赖 `config-wizard/` |
| 加界面分区或覆盖层 | 主屏拆在 `src/tui/screens/chat/`（`chat.tsx` 只留薄入口 `Chat`：取 controller + 向导分支 + 渲染 `ChatView`；`use-chat-controller.ts` 编排 hooks，`chat-view.tsx` 是分区子组件 `TranscriptArea` / `ComposerArea` / `InputArea` / `MenuArea` / `OverlayArea`，`use-chat-session.ts` / `use-chat-input.ts` / `support.ts` / `types.ts` 各自归口；通用基础组件在 `components.tsx`；覆盖层走 `use-overlays.ts` 的栈） |
| 加按键 | `src/tui/screens/chat/use-chat-keymap.ts` 的 `useChatKeymap` 主表（特殊键前置 + Ctrl 字符表分派）；可拆到 `screens/common-keys.ts`；勿引入 Alt 组合 |
| 加设置项的读取 | `src/settings.ts` 的 `preferencesOf`（缺格 / 类型异常时静默回落缺省值；`readViewMode` 仍保留自己的启动告警）与 `src/config.ts` 的 `Preferences` |
| 改文案 | 只改 `src/i18n/` 四本词典；界面与 stdio 共用一份 `t()` |
| 加顶层参数 / 模式 | `src/mode.ts`（`parseFlags` + `classifyInvocation` 解析）→ `src/app.ts`（分派）→ 对应出口模块；`CliApp` 的 `CliAppDeps` 测试 seam（io / runStdio / runTui / readStatus / hook / locale / stdin 等）仍保留，`app.test.ts` 与 `stdio.test.ts` 大量使用，改动顶层流程时沿用已有 seam |

## 改完自检

`tsc` 0 error（`npm test` 的 pretest 已覆盖）、`npm run build`、单元册全绿；动了命令或文案顺带跑一遍 `npm run guard:i18n`（dict-guard 与 i18n-guard）；发布前 `npm run test:all`。

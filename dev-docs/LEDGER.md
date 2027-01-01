# 文档地图

[English README](../README.md) · [中文 README](../README.zh.md)

| 文件 | 讲什么 | 什么时候读 |
|---|---|---|
| [`PRD.md`](PRD.md) | 产品是什么：两种形态、连接、界面、命令、配置中心、升级、错误、语言与主题、明确不做 | 想改产品行为之前 |
| [`TRD.md`](TRD.md) | 技术结构：分层、模块地图、连接与会话、TUI 渲染、输入模型、命令与配置中心、构建与测试 | 动手前、改结构之前 |
| [`DEVELOPING.md`](DEVELOPING.md) | 怎么搭、怎么验、代码在哪儿、加命令 / 步骤 / 分区的落点 | 第一次动手 |

本仓其余文档（不属本册，只列关系）：

- `docs/zh/` 与 `docs/en/`：面向使用者的 17 页（interface、commands、sessions、extensions/*、configuration/*、pipeline、troubleshooting…），由 `docs/manifest.json` 编目。产品行为写进了 dev-docs 时，应以代码为准核对；两处不需要逐句对齐。
- `README.md` / `README.zh.md`：安装、两种模式与常用键的入口描述。
- `CHANGELOG.md`：按版本记录行为变化；`[Unreleased]` 里的条目往往就是当前代码事实的来历。

/**
 * `ai` 的入口：这一笔只有连接层与镜像，产物也只有一个入口。
 *
 * 后面几笔（TUI、`/` 命令、stdio 管道）会各占一个 `rolldown.config.mjs` 的入口，命令行参数与
 * 分派写在那里。今天这个文件只有一件事：把连接层那两样东西放出去，让 `dist/index.js` 有东西可指，
 * 也让「从产物里能拿到 `openHost`」这件事有据可依（`check:imports` 那一类门要读产物）。
 */
export * from "./server-client/index.js";

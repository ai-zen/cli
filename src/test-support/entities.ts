/**
 * 一摊**真宿主**的三份实体：把用例要的那几条端点 / 文本模型 / 图片模型写进 `<数据根>/v2/ai-zen.db`。
 *
 * 为什么要有它：第二期 2a 之后这三样住在 `Store` 的三组里（`TRD.md` §18.6），清单读口是「出厂目录
 * （注入的那一份，不进库）+ 库里那几条」—— 写在 `config.json` 里那三个数组，宿主**已经不读了**。
 * 于是真宿主台面把 `fake` 端点与 `fake-model` 写在 `config.json` 里那一手落空：`session.create` 当场
 * 报「用不了配置里的 defaultModel：配置里没有 id 为 fake-model 的模型」。
 *
 * 为什么这里直接写库、不加一条“把旧文件迁过来”的规矩：那是第三期的活（老数据根 `config.json` 的迁移），
 * 这一笔不替它做，也不假装有。台面只是要「这一摊的库里已经有那几条」—— 与 SDK 侧的
 * `test/bed.ts` 的 `seedCatalog(app, X_CONFIG)` 同一个意思（那边是同一个进程里 `app.store` 直写；
 * 这一侧宿主是子进程，所以在它起来之前先把库开出来写那几条）。
 *
 * 写的是 `SqliteStore` 的那两张表（`endpoints` / `models` / `image_models`，`id` + `payload` 整条）——
 * 它就在 SDK 的包根导出（`@ai-zen/agents-sdk` 的 `SqliteStore`），这一份不自己拼 SQL 也不认识表名。
 */
import { SqliteStore } from "@ai-zen/agents-sdk";

/** 三份清单（形状就是 `config.json` 那三个数组里的条目，一条一条照原样写进库） */
export interface EntitiesSeed {
  readonly endpoints?: readonly Record<string, unknown>[];
  readonly models?: readonly Record<string, unknown>[];
  readonly imageModels?: readonly Record<string, unknown>[];
}

/**
 * 把这一摊的实体写进库；宿主起来之前调（或宿主还没读过库的时候：库是每次打开现读的）。
 *
 * 三条数组各按给出来的顺序写（`list` 按写入先后交回，与出厂那几条拼时这就是「用户自建的跟在后头」
 * 那一段的次序）。没有的一条不写；库里已经有同 id 的那一行就换掉它（`put` 的语义，与宿主那一侧同一
 * 句）。
 */
export function seedEntities(databaseFile: string, entities: EntitiesSeed): void {
  const store = new SqliteStore(databaseFile);
  try {
    for (const row of entities.endpoints ?? []) store.endpoints.put(row as { readonly id: string });
    for (const row of entities.models ?? []) store.models.put(row as { readonly id: string });
    for (const row of entities.imageModels ?? [])
      store.imageModels.put(row as { readonly id: string });
  } finally {
    store.close();
  }
}

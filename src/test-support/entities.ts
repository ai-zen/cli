import { SqliteStore } from "@ai-zen/agents-sdk";

interface EntitiesSeed {
  readonly endpoints?: readonly Record<string, unknown>[];
  readonly models?: readonly Record<string, unknown>[];
  readonly imageModels?: readonly Record<string, unknown>[];
}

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

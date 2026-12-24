import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface EntitiesSeed {
  readonly endpoints?: readonly Record<string, unknown>[];
  readonly models?: readonly Record<string, unknown>[];
  readonly imageModels?: readonly Record<string, unknown>[];
}

export function seedEntities(databaseFile: string, entities: EntitiesSeed): void {
  const modelsFile = join(dirname(databaseFile), "models.json");
  mkdirSync(dirname(modelsFile), { recursive: true });
  const temporary = `${modelsFile}.${process.pid}.tmp`;
  writeFileSync(
    temporary,
    `${JSON.stringify(
      {
        endpoints: entities.endpoints ?? [],
        textModels: entities.models ?? [],
        imageModels: entities.imageModels ?? [],
      },
      null,
      2,
    )}\n`,
    { encoding: "utf-8", mode: 0o600 },
  );
  renameSync(temporary, modelsFile);
}

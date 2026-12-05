import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LogSink } from "@ai-zen/agents-logger";
import { cliEnv } from "../env.js";
import { readMemoryFile, type MemoryRead } from "../local-memory.js";
import { detectLocale, setLocale, getLocale, normalizeLocale, type Locale } from "./index.js";

function preferencesFile(): string {
  return process.env.AIZ_PREFERENCES_FILE || join(cliEnv().aiZenDir, "cli", "preferences.json");
}

export interface CliPreferences {
  language?: Locale;
}

export async function readPreferences(
  logger: LogSink,
  file: string = preferencesFile(),
): Promise<CliPreferences> {
  return preferencesOf(await readMemoryFile(file, logger));
}

function preferencesOf(read: MemoryRead): CliPreferences {
  if (read.kind !== "value") return {};
  const language = read.entries.language;
  const normalized = typeof language === "string" ? normalizeLocale(language) : null;
  return normalized ? { language: normalized } : {};
}

export async function writePreferences(
  next: CliPreferences,
  logger: LogSink,
  file: string = preferencesFile(),
): Promise<void> {
  const payload: CliPreferences = {};
  if (next.language) payload.language = next.language;
  try {
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
    await rename(tmp, file);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    logger.warn(`记不住界面偏好 ${file}：${reason}（下次启动会重新识别语言）`);
  }
}

export async function initLocale(
  logger: LogSink,
  file: string = preferencesFile(),
): Promise<Locale> {
  const read = await readMemoryFile(file, logger);
  const prefs = preferencesOf(read);
  const locale = prefs.language ?? detectLocale();
  setLocale(locale);
  if (!prefs.language && read.kind !== "broken") {
    await writePreferences({ language: locale }, logger, file);
  }
  return locale;
}

export async function persistLocale(
  locale: Locale,
  logger: LogSink,
  file: string = preferencesFile(),
): Promise<void> {
  setLocale(locale);
  await writePreferences({ language: locale }, logger, file);
}

export interface HostLocaleSource {
  read(): Promise<string | undefined>;
  write(locale: Locale): Promise<void>;
}

export async function syncLocaleToHost(host: HostLocaleSource, logger: LogSink): Promise<void> {
  let hostLanguage: Locale | null;
  try {
    hostLanguage = normalizeLocale(await host.read());
  } catch (error) {
    logger.warn(`读不到宿主的语言设置：${reasonOf(error)}（宿主那侧保持原样）`);
    return;
  }

  const locale = getLocale();
  if (hostLanguage === locale) return;

  try {
    await host.write(locale);
  } catch (error) {
    logger.warn(`写不进宿主的语言设置：${reasonOf(error)}（宿主那侧仍是原样）`);
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

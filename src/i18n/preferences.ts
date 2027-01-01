import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk";

import { cliEnv } from "../env.js";
import { failureLogText } from "../failure.js";
import { readMemoryFile, type MemoryRead } from "../local-memory.js";
import { detectLocale, getLocale, normalizeLocale, setLocale, t, type Locale } from "./index.js";

const THEME_PREFERENCES = ["auto", "dark", "light"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

function preferencesFile(): string {
  return (
    process.env.AIZ_PREFERENCES_FILE ||
    join(pathsFor(cliEnv().aiZenDir).generationDir, "cli", "preferences.json")
  );
}

interface CliPreferences {
  language?: Locale;
  theme?: ThemePreference;
}

interface InitPreferences {
  readonly language: Locale;
  readonly theme: ThemePreference;
}

export async function readPreferences(
  logger: (line: string) => void,
  file: string = preferencesFile(),
): Promise<CliPreferences> {
  return preferencesOf(await readMemoryFile(file, logger));
}

function preferencesOf(read: MemoryRead): CliPreferences {
  if (read.kind !== "value") return {};
  const out: CliPreferences = {};
  const language =
    typeof read.entries.language === "string" ? normalizeLocale(read.entries.language) : null;
  if (language !== null) out.language = language;
  if (isThemePreference(read.entries.theme)) out.theme = read.entries.theme;
  return out;
}

async function savePreferences(
  next: CliPreferences,
  logger: (line: string) => void,
  file: string,
): Promise<void> {
  const payload: CliPreferences = {};
  if (next.language) payload.language = next.language;
  if (next.theme) payload.theme = next.theme;
  try {
    await mkdir(dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf-8");
    await rename(tmp, file);
  } catch (error) {
    logger(t("preferences.saveFailed", { file, error: failureLogText(error) }));
  }
}

export async function writePreferences(
  next: CliPreferences,
  logger: (line: string) => void,
  file: string = preferencesFile(),
): Promise<void> {
  const existing = await readPreferences(logger, file);
  await savePreferences({ ...existing, ...next }, logger, file);
}

export async function initPreferences(
  logger: (line: string) => void,
  file: string = preferencesFile(),
): Promise<InitPreferences> {
  const read = await readMemoryFile(file, logger);
  const prefs = preferencesOf(read);
  const language = prefs.language ?? detectLocale();
  setLocale(language);
  if (!prefs.language && read.kind !== "broken") {
    await savePreferences({ ...prefs, language }, logger, file);
  }
  return { language, theme: prefs.theme ?? "auto" };
}

export async function initLocale(
  logger: (line: string) => void,
  file: string = preferencesFile(),
): Promise<Locale> {
  return (await initPreferences(logger, file)).language;
}

export async function persistLocale(
  locale: Locale,
  logger: (line: string) => void,
  file: string = preferencesFile(),
): Promise<void> {
  setLocale(locale);
  await writePreferences({ language: locale }, logger, file);
}

export async function persistTheme(
  theme: ThemePreference,
  logger: (line: string) => void,
  file: string = preferencesFile(),
): Promise<void> {
  await writePreferences({ theme }, logger, file);
}

interface HostLocaleSource {
  read(): Promise<string | undefined>;
  write(locale: Locale): Promise<void>;
}

export async function syncLocaleToHost(
  host: HostLocaleSource,
  logger: (line: string) => void,
): Promise<void> {
  let hostLanguage: Locale | null;
  try {
    hostLanguage = normalizeLocale(await host.read());
  } catch (error) {
    logger(t("preferences.hostReadFailed", { error: failureLogText(error) }));
    return;
  }

  const locale = getLocale();
  if (hostLanguage === locale) return;

  try {
    await host.write(locale);
  } catch (error) {
    logger(t("preferences.hostWriteFailed", { error: failureLogText(error) }));
  }
}

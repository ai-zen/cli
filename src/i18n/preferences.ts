/**
 * 界面语言那一份偏好的读写，以及连上宿主之后把本机语言同步过去。
 *
 * 保证什么：第一次启动认一次语言就落盘，之后每次启动读盘，不再跟着系统语言变；盘上那一份读
 * 不懂（不是 JSON、值不在两种语言里）时按「没有设置」继续，而且一个字节都不动它 —— 写回
 * 就等于把用户那一份覆盖成这次的识别结果，下次就没人知道原来是什么。
 *
 * 报出去的那几句话（写不进去、读不到宿主那一格）通过 `logger` 交给调用方：这一处原来进 cli
 * 日志，日志转通知那条路已经作废（它建在已删除的日志包上），所以这里只交出成品句子。
 *
 * 方向只有客户端 → 宿主：宿主的语言不回头覆盖界面。
 */
import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { pathsFor } from "@ai-zen/agents-sdk/host";

import { cliEnv } from "../env.js";
import { failureLogText } from "../failure.js";
import { readMemoryFile, type MemoryRead } from "../local-memory.js";
import { detectLocale, setLocale, getLocale, normalizeLocale, type Locale } from "./index.js";

function preferencesFile(): string {
  return (
    process.env.AIZ_PREFERENCES_FILE || join(pathsFor(cliEnv().aiZenDir).cliDir, "preferences.json")
  );
}

export interface CliPreferences {
  language?: Locale;
}

export async function readPreferences(
  logger: (line: string) => void,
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
  logger: (line: string) => void,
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
    logger(`记不住界面偏好 ${file}：${failureLogText(error)}（下次启动会重新识别语言）`);
  }
}

export async function initLocale(
  logger: (line: string) => void,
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
  logger: (line: string) => void,
  file: string = preferencesFile(),
): Promise<void> {
  setLocale(locale);
  await writePreferences({ language: locale }, logger, file);
}

export interface HostLocaleSource {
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
    logger(`读不到宿主的语言设置：${failureLogText(error)}（宿主那侧保持原样）`);
    return;
  }

  const locale = getLocale();
  if (hostLanguage === locale) return;

  try {
    await host.write(locale);
  } catch (error) {
    logger(`写不进宿主的语言设置：${failureLogText(error)}（宿主那侧仍是原样）`);
  }
}

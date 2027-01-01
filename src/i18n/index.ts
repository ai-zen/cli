import { en } from "./en.js";
import { zh } from "./zh.js";
import { en as enWizard } from "./en-wizard.js";
import { zh as zhWizard } from "./zh-wizard.js";

export type Locale = "zh" | "en";

type InterpolateParams = Record<string, string | number>;

export const SUPPORTED_LOCALES: readonly Locale[] = ["en", "zh"];

export const DEFAULT_LOCALE: Locale = "en";

const DICTS: Record<Locale, Record<string, string>> = {
  zh: { ...zh, ...zhWizard },
  en: { ...en, ...enWizard },
};

let currentLocale: Locale = DEFAULT_LOCALE;

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(locale: Locale): void {
  currentLocale = normalizeLocale(locale) ?? DEFAULT_LOCALE;
}

export function normalizeLocale(value: string | null | undefined): Locale | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (!v) return null;
  if (v.startsWith("zh")) return "zh";
  if (v.startsWith("en")) return "en";
  return null;
}

function systemLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

export function detectLocale(
  env: NodeJS.ProcessEnv = process.env,
  sys: string | undefined = systemLocale(),
): Locale {
  const candidates = [env.LC_ALL, env.LC_MESSAGES, env.LANG, sys];
  for (const raw of candidates) {
    const hit = normalizeLocale(raw);
    if (hit) return hit;
  }
  return DEFAULT_LOCALE;
}

export function t(key: string, params?: InterpolateParams): string {
  const template = DICTS[currentLocale][key] ?? DICTS.en[key];
  if (template === undefined) return key;
  return interpolate(template, params);
}

function interpolate(template: string, params?: InterpolateParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

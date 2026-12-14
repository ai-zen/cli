import { createRequire } from "module";

declare const __CLI_VERSION__: string | undefined;
declare const __SDK_VERSION__: string | undefined;
declare const __CORE_VERSION__: string | undefined;
declare const __AGENTS_HOST_RANGE__: string | undefined;

const require = createRequire(import.meta.url);

function readPkgVersion(spec: string): string {
  try {
    const pkg = require(spec) as { version?: string };
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

function readDevDependency(name: string): string {
  let spec = "";
  try {
    const pkg = require("../package.json") as { devDependencies?: Record<string, string> };
    spec = pkg.devDependencies?.[name] ?? "";
  } catch {
    return "";
  }
  if (spec === "" || /^[\^~]?\d/.test(spec)) return spec;
  const version = readPkgVersion(`${name}/package.json`);
  return version === "unknown" ? "" : `^${version}`;
}

export const CLI_VERSION =
  typeof __CLI_VERSION__ === "string" ? __CLI_VERSION__ : readPkgVersion("../package.json");

export const SDK_VERSION =
  typeof __SDK_VERSION__ === "string"
    ? __SDK_VERSION__
    : readPkgVersion("@ai-zen/agents-sdk/package.json");

export const CORE_VERSION =
  typeof __CORE_VERSION__ === "string"
    ? __CORE_VERSION__
    : readPkgVersion("@ai-zen/agents-core/package.json");

export const AGENTS_HOST_RANGE =
  typeof __AGENTS_HOST_RANGE__ === "string"
    ? __AGENTS_HOST_RANGE__
    : readDevDependency("@ai-zen/agents-host");

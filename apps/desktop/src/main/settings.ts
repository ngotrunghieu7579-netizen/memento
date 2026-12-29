// Non-secret settings live in <data folder>\config.json (blueprint §3). Each key has one owner:
// the app owns `graphicsQuality`, `firstRunDone`, `onboarding`, `usagePing` and `usageCount`
// (an old `appearance` key is ignored: appearance now lives in the local window profile); the back end owns `summarizer` and `backups`
// and writes them itself (packages/backend/src/config.ts). A write here keeps every other key.
import { readSettingsText, updateConfigFile } from "@kepler/backend/config";

/** The space's quality tier (space spec §11). Auto picks one from the measured frame time. */
export type GraphicsQuality = "auto" | "high" | "balanced" | "low";
const GRAPHICS_QUALITIES: readonly GraphicsQuality[] = ["auto", "high", "balanced", "low"];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** For reading a setting: anything missing or broken gives an empty object, so the default is used. */
function readConfig(dataDir: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(readSettingsText(dataDir).replace(/^\uFEFF/, ""));
    return isObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Both processes preserve the other owner's keys and use the same private, atomic writer. */
function writeSetting(dataDir: string, key: string, value: unknown): void {
  updateConfigFile(dataDir, (config) => ({ ...config, [key]: value }));
}

export function readGraphicsQuality(dataDir: string): GraphicsQuality {
  const value = readConfig(dataDir).graphicsQuality;
  return isGraphicsQuality(value) ? value : "auto";
}

export function writeGraphicsQuality(dataDir: string, quality: GraphicsQuality): void {
  writeSetting(dataDir, "graphicsQuality", quality);
}

export function isGraphicsQuality(value: unknown): value is GraphicsQuality {
  return GRAPHICS_QUALITIES.includes(value as GraphicsQuality);
}

/** First-run setup has been finished or skipped. Only an explicit `true` counts. */
export function readFirstRunDone(dataDir: string): boolean {
  return readConfig(dataDir).firstRunDone === true;
}

/** Records that first-run setup is over, so it isn't shown again. Refuses a config.json that isn't an object. */
export function writeFirstRunDone(dataDir: string): void {
  // Completing or skipping setup without answering leaves reporting off. Don't prompt again on upgrade.
  updateConfigFile(dataDir, (config) => ({
    ...config,
    firstRunDone: true,
    ...(config.usagePing === undefined ? { usagePing: false } : {}),
  }));
}

/** Legacy true covered only version and OS. Never infer expanded consent from it. */
function usageRecord(config: Record<string, unknown>) {
  const record = config.usageCount;
  if (
    !isObject(record) ||
    record.version !== 2 ||
    (record.install !== "new" && record.install !== "existing")
  )
    return null;
  const lastDay = record.lastDay;
  if (
    lastDay !== null &&
    (typeof lastDay !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(lastDay) ||
      !Number.isFinite(Date.parse(lastDay)) ||
      new Date(lastDay).toISOString().slice(0, 10) !== lastDay)
  )
    return null;
  return { install: record.install as "new" | "existing", lastDay };
}

export function usageChoiceDue(dataDir: string): boolean {
  const config = readConfig(dataDir);
  return (
    config.usageOfferSeen !== true &&
    (config.usagePing === undefined || config.usagePing === true) &&
    config.usageCount === undefined
  );
}

/** An unanswered upgrade offer never authorizes reporting, even on a later launch. */
export function markUsageOfferSeen(dataDir: string): void {
  updateConfigFile(dataDir, (config) => ({ ...config, usageOfferSeen: true }));
}

export function readUsagePing(dataDir: string) {
  const config = readConfig(dataDir);
  const record = usageRecord(config);
  return {
    enabled: config.usagePing === true && record !== null,
    lastSent: record?.lastDay ?? null,
    install: record?.install,
    legacyDay: typeof config.usagePingLastSent === "string" ? config.usagePingLastSent : undefined,
  };
}

export function writeUsagePing(dataDir: string, enabled: boolean): void {
  updateConfigFile(dataDir, (config) => ({
    ...config,
    usagePing: enabled,
    usageCount: {
      version: 2,
      ...(usageRecord(config) ?? {
        install: config.firstRunDone === true ? "existing" : "new",
        lastDay: null,
      }),
    },
  }));
}

export function writeUsagePingLastSent(dataDir: string, day: string): void {
  updateConfigFile(dataDir, (config) => {
    const record = usageRecord(config);
    if (!record) return config;
    return { ...config, usageCount: { ...record, version: 2, lastDay: day } };
  });
}

/**
 * What the onboarding remembers (the app owns the `onboarding` key): when first-run setup ended,
 * so the Get started card counts only what happens after it; whether the card was dismissed; and
 * the items it has ticked, so a tick stays once seen. Every field is optional: an old config.json
 * without the key reads as {}.
 */
export interface Onboarding {
  /** ISO time first-run setup ended (finished or skipped). */
  setupFinishedAt?: string;
  checklistDismissed?: boolean;
  checklistTicks?: string[];
}

const TICK = /^[a-z][a-z-]{0,31}$/;
const MAX_TICKS = 32;

const isTicks = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length <= MAX_TICKS &&
  value.every((v) => typeof v === "string" && TICK.test(v));

const isIsoTime = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));

/** The valid fields of a stored or sent object; anything else is dropped. */
function onboardingFields(value: unknown): Onboarding {
  if (!isObject(value)) return {};
  const out: Onboarding = {};
  if (isIsoTime(value.setupFinishedAt)) out.setupFinishedAt = value.setupFinishedAt;
  if (typeof value.checklistDismissed === "boolean")
    out.checklistDismissed = value.checklistDismissed;
  if (isTicks(value.checklistTicks)) out.checklistTicks = [...new Set(value.checklistTicks)];
  return out;
}

export function readOnboarding(dataDir: string): Onboarding {
  return onboardingFields(readConfig(dataDir).onboarding);
}

/**
 * A patch the window may send: an object whose every key is a known field of the right type.
 * Anything else is refused whole, as the graphics handler refuses an unknown tier.
 */
export function isOnboardingPatch(value: unknown): value is Onboarding {
  if (!isObject(value)) return false;
  const known = new Set(["setupFinishedAt", "checklistDismissed", "checklistTicks"]);
  if (!Object.keys(value).every((key) => known.has(key))) return false;
  return Object.keys(onboardingFields(value)).length === Object.keys(value).length;
}

/**
 * Merges `patch` into the stored object and keeps every other key of config.json. Ticks are a
 * union with the stored ones, so two ticks written close together never lose each other. Returns
 * what is stored now.
 */
export function writeOnboarding(dataDir: string, patch: Onboarding): Onboarding {
  const stored = readOnboarding(dataDir);
  const next: Onboarding = { ...stored, ...onboardingFields(patch) };
  if (patch.checklistTicks) {
    next.checklistTicks = [...new Set([...(stored.checklistTicks ?? []), ...patch.checklistTicks])];
  }
  writeSetting(dataDir, "onboarding", next);
  return next;
}

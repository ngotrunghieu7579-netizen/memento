/** Lightweight provider catalog. Keep this module free of runtime imports. */
export const SUBSCRIPTION_PROVIDERS = ["claude-code"] as const;
export const API_PROVIDERS = ["anthropic", "openai", "google"] as const;
export const PROVIDERS = [...SUBSCRIPTION_PROVIDERS, ...API_PROVIDERS] as const;

export type Provider = (typeof PROVIDERS)[number];
export type KeyProvider = (typeof API_PROVIDERS)[number];

export function isKeyProvider(id: Provider): id is KeyProvider {
  return (API_PROVIDERS as readonly Provider[]).includes(id);
}

export const DEFAULT_MODEL: Record<Provider, string> = {
  "claude-code": "haiku",
  anthropic: "claude-haiku-5-5",
  openai: "gpt-6-luna",
  google: "gemini-3.5-flash-lite",
};

/** The models Settings offers. `price`: US dollars per million tokens in and out, as of 2026-12. */
export const MODELS: Record<
  Provider,
  readonly { id: string; label: string; price: readonly [number, number] | null }[]
> = {
  "claude-code": [
    { id: "haiku", label: "Haiku", price: null },
    { id: "sonnet", label: "Sonnet", price: null },
  ],
  anthropic: [
    { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", price: [0.1, 0.5] },
    { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", price: [2, 10] },
  ],
  openai: [{ id: "gpt-6-luna", label: "GPT-6 Luna", price: [0.1, 0.5] }],
  google: [{ id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", price: [0.3, 2.5] }],
};

/** Settings groups by company. Consent and billing still belong to the exact connection. */
export const COMPANY = {
  "claude-code": "Anthropic",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
} as const satisfies Record<Provider, string>;

export const PROVIDER_NAME: Record<Provider, string> = {
  "claude-code": "Claude Code",
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

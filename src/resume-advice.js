import { costOf } from './claude-usage.js';

export const RESUME_IDLE_MS = 3600_000;     // the cache of a conversation lives an hour
export const RESUME_BIG_TOKENS = 300_000;   // below this, rereading is cheap enough not to ask

/** The advice for continuing a conversation of `tokens` (the size of its last request) on `model`, last answered at `at`
    (ms): null — just continue; else {tokens, idle_ms, cost} (cost in dollars, null for a model with no price). */
export function resumeAdvice({ tokens, model, at, thirdParty = false } = {}, now = Date.now()) {
  if (!Number.isFinite(tokens) || !Number.isFinite(at)) return null;
  const idle = now - at;
  if (idle < RESUME_IDLE_MS || tokens < RESUME_BIG_TOKENS) return null;
  const c = thirdParty ? null : costOf(model, 0, { input: 0, output: 0, cache_read: 0, cache_5m: 0, cache_1h: tokens });
  return { tokens, idle_ms: idle, cost: c === null ? null : Math.round(c * 100) / 100, model: model || null };
}

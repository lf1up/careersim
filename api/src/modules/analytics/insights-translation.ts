import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import type { AgentClient } from '../../agent/client.js';
import type { Locale } from '../../agent/locales.js';

const cacheSeconds = 24 * 60 * 60;
const maxLocalEntries = 256;
const translationsSchema = z.array(z.string().trim().min(1).max(2000));

export type TranslateInsights = (userId: string, locale: Locale, texts: string[]) => Promise<string[]>;

export function createInsightTranslator(
  agent: Pick<AgentClient, 'translateInsights'>,
  redis: Pick<Redis, 'get' | 'setex' | 'status'> | null,
): TranslateInsights {
  const local = new Map<string, { expiresAt: number; translations: string[] }>();
  const pending = new Map<string, Promise<string[]>>();

  return async (userId, locale, texts) => {
    const digest = createHash('sha256').update(JSON.stringify(texts)).digest('hex');
    const key = `analytics:insights:v1:${userId}:${locale}:${digest}`;
    const cached = local.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.translations;
    const existing = pending.get(key);
    if (existing) return existing;

    const schema = translationsSchema.length(texts.length);
    const result = (async () => {
      let translations: string[] | undefined;
      if (redis?.status === 'ready') {
        try {
          const value = await redis.get(key);
          if (value !== null) translations = schema.parse(JSON.parse(value));
        } catch {
          // A cache failure does not prevent translation.
        }
      }
      if (!translations) {
        translations = schema.parse((await agent.translateInsights(locale, texts)).translations);
        if (redis?.status === 'ready') {
          void redis.setex(key, cacheSeconds, JSON.stringify(translations)).catch(() => {});
        }
      }
      local.delete(key);
      local.set(key, { expiresAt: Date.now() + cacheSeconds * 1000, translations });
      if (local.size > maxLocalEntries) {
        const oldest = local.keys().next().value;
        if (oldest !== undefined) local.delete(oldest);
      }
      return translations;
    })();

    pending.set(key, result);
    try {
      return await result;
    } finally {
      pending.delete(key);
    }
  };
}

/** Some older reports used English copy despite the session's Russian locale. */
export function insightLocale(text: string, practiceLocale: Locale): Locale {
  if (practiceLocale === 'en' || practiceLocale === 'ru') {
    const cyrillic = text.match(/\p{Script=Cyrillic}/gu)?.length ?? 0;
    const latin = text.match(/\p{Script=Latin}/gu)?.length ?? 0;
    if (cyrillic > latin) return 'ru';
    if (cyrillic === 0 && latin > 0) return 'en';
  }
  return practiceLocale;
}

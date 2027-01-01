import { z } from 'zod';

export const localeSchema = z.enum(['en', 'ru']);
export const practiceLocaleSchema = localeSchema;
export type Locale = z.infer<typeof localeSchema>;
export type PracticeLocale = Locale;

export const voicePracticeLocales: ReadonlySet<PracticeLocale> = new Set(['en', 'ru']);

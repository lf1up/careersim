'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import React, { useMemo, useState } from 'react';
import Link from '@/components/layout/LocalizedLink';

import { useAuth } from '@/contexts/AuthContext';
import { simulationCreateAction, simulationHref } from '@/extensions';
import { goalCountLabel } from '@/lib/locales';
import type { Simulation } from '@/lib/types';
import { difficultyColor, difficultyLabel } from '@/lib/simulation-meta';
import { RetroCard } from '@/components/ui/RetroCard';
import { RetroBadge } from '@/components/ui/RetroBadge';
import { SimulationPortrait } from '@/components/ui/SimulationPortrait';

export function SimulationsClient({
  initialSimulations,
}: {
  initialSimulations: Simulation[];
}) {
  const t = useTranslate();
  const locale = useLocale();
  const [query, setQuery] = useState('');
  const { isAuthenticated } = useAuth();
  const createAction = simulationCreateAction(isAuthenticated);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return initialSimulations;
    return initialSimulations.filter((s) => {
      const haystack = [
        s.title,
        s.slug,
        s.persona_name,
        s.description ?? '',
        ...(s.skills_to_learn ?? []),
        ...(s.tags ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [initialSimulations, query]);

  return (
    <div className="space-y-6 pb-3 sm:mr-[-5px] sm:pb-4 retro-fade-in">
      <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0 lg:flex-1">
          <h1 className="text-2xl sm:text-3xl font-retro tracking-wider2 text-retro-ink dark:text-retro-ink-dark">
            {t("AI career simulations")}
          </h1>
          <p className="text-sm text-secondary-600 dark:text-secondary-400 mt-1">
            {t("Pick a scenario to practice. Each one pairs you with a persona and a set of conversation goals.")}
          </p>
        </div>
        <div className="ml-auto flex w-full min-w-0 items-center justify-end gap-3 lg:w-auto lg:shrink-0" role="group" aria-label={t("Simulation tools")}>
          <div className="w-72 min-w-0 shrink">
            <label className="sr-only" htmlFor="simulation-search">
              {t("Search simulations")}
            </label>
            <input
              id="simulation-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Search by title, skill, or tag...")}
              className="retro-input w-full"
            />
          </div>
          {createAction && (
            <Link
              href={createAction.href}
              className="retro-btn-base inline-flex shrink-0 items-center gap-2 px-4 py-2 text-sm font-semibold bg-white dark:bg-retro-surface-dark text-retro-ink dark:text-retro-ink-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-retro-ink-dark focus-visible:ring-offset-2"
            >
              {createAction.label}{' '}
              {createAction.badge && (
                <RetroBadge color="yellow" className="px-1.5 py-0 text-[10px] leading-4 shadow-none">
                  {createAction.badge}
                </RetroBadge>
              )}
            </Link>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <RetroCard>
          <p className="text-sm text-secondary-600 dark:text-secondary-400">
            {initialSimulations.length === 0
              ? t("No simulations available yet. Check back soon.")
              : locale === 'ru' ? `По запросу «${query}» ничего не найдено.` : `No simulations match "${query}".`}
          </p>
        </RetroCard>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 retro-stagger">
          {filtered.map((sim) => (
            <Link
              key={sim.slug}
              href={simulationHref(sim.slug)}
              className="block h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-retro-ink-dark focus-visible:ring-offset-2"
            >
              <RetroCard
                className="flex flex-col h-full retro-card-interactive"
                bodyClassName="flex-1 flex flex-col"
                title={sim.title}
                subtitle={<span className="font-monoRetro">{sim.slug}</span>}
              >
                <SimulationPortrait
                  simulation={sim}
                  // Cards top out at ~520px on the xl 3-column grid; let
                  // the optimizer pick a 640px source for crisp 2x DPR.
                  sizes="(max-width: 768px) 100vw, (max-width: 1280px) 50vw, 33vw"
                  className="mb-6"
                />
                <div className="flex-1 space-y-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <RetroBadge color="cyan">{sim.persona_name}</RetroBadge>
                    <RetroBadge color={difficultyColor(sim.difficulty)}>
                      {t(difficultyLabel(sim.difficulty))}
                    </RetroBadge>
                    {typeof sim.estimated_duration_minutes === 'number' && (
                      <RetroBadge color="default">
                        ~{sim.estimated_duration_minutes} {locale === 'ru' ? 'мин' : 'min'}
                      </RetroBadge>
                    )}
                    {typeof sim.goal_count === 'number' && sim.goal_count > 0 && (
                      <RetroBadge color="purple">
                        {goalCountLabel(sim.goal_count, locale)}
                      </RetroBadge>
                    )}
                  </div>

                  {sim.description && (
                    <p className="text-sm text-retro-ink dark:text-retro-ink-dark">
                      {sim.description}
                    </p>
                  )}

                  {sim.skills_to_learn && sim.skills_to_learn.length > 0 && (
                    <div>
                      <p className="text-[10px] font-semibold tracking-wider2 text-secondary-600 dark:text-secondary-400 mb-1.5">
                        {t("SKILLS")}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {sim.skills_to_learn.slice(0, 5).map((skill) => (
                          <RetroBadge key={skill} color="teal">
                            {skill}
                          </RetroBadge>
                        ))}
                        {sim.skills_to_learn.length > 5 && (
                          <RetroBadge color="default">
                            +{sim.skills_to_learn.length - 5}
                          </RetroBadge>
                        )}
                      </div>
                    </div>
                  )}

                  {sim.tags && sim.tags.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {sim.tags.map((tag) => (
                        <span
                          key={tag}
                          className="text-[11px] font-monoRetro text-secondary-600 dark:text-secondary-400"
                        >
                          #{tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-5 flex items-center justify-end gap-2 text-xs font-semibold tracking-wider2 text-retro-ink dark:text-retro-ink-dark">
                  <span>{t("VIEW DETAILS")}</span>
                  <span aria-hidden className="text-base">
                    →
                  </span>
                </div>
              </RetroCard>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

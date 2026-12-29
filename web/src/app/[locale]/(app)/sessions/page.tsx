'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { useLocalizedRouter } from '@/lib/use-localized-router';
import React, { useEffect, useMemo, useState } from 'react';
import Link from '@/components/layout/LocalizedLink';

import toast from 'react-hot-toast';

import { simulationHref, simulationLabel } from '@/extensions';
import { apiClient } from '@/lib/api';
import { formatMessage, goalCountLabel, messageCountLabel } from '@/lib/locales';
import type { SessionSummary, Simulation } from '@/lib/types';
import {
  difficultyColor,
  difficultyLabel,
  indexSimulations,
} from '@/lib/simulation-meta';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { RetroCard } from '@/components/ui/RetroCard';
import { RetroBadge } from '@/components/ui/RetroBadge';
import { Button } from '@/components/ui/Button';
import { GoalProgressSummary } from '@/components/chat/GoalProgressTracker';

export default function SessionsPage() {
  const t = useTranslate();
  const locale = useLocale();
  const router = useLocalizedRouter();
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [simulations, setSimulations] = useState<Simulation[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        // Sessions only carry `simulation_slug`; fetch the catalogue in
        // parallel so we can surface the title, difficulty, goal count,
        // and persona name inline on each row.
        const [rows, sims] = await Promise.all([
          apiClient.listSessions(),
          apiClient.listSimulations(locale),
        ]);
        if (!cancelled) {
          setSessions(rows);
          setSimulations(sims);
        }
      } catch (err) {
        if (!cancelled) {
          toast.error(err instanceof Error ? err.message : t("Failed to load sessions"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [locale, t]);

  const simulationBySlug = useMemo(
    () => indexSimulations(simulations),
    [simulations],
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  const sorted = [...sessions].sort(
    (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
  );

  return (
    <div className="space-y-6 pb-3 min-[600px]:pr-2 sm:pb-4 sm:pr-0 retro-fade-in">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl sm:text-3xl font-retro tracking-wider2 text-retro-ink dark:text-retro-ink-dark">
            {t("MY SESSIONS")}
          </h1>
          <p className="text-sm text-secondary-600 dark:text-secondary-400 mt-1">
            {t("Every conversation you've started with a persona.")}
          </p>
        </div>
        <Link href="/simulations">
          <Button variant="primary">{t("Start new session")}</Button>
        </Link>
      </div>

      {sorted.length === 0 ? (
        <RetroCard>
          <p className="text-sm text-secondary-600 dark:text-secondary-400">
            {t("No sessions yet.")}{' '}
            <Link href="/simulations" className="underline text-primary-600 dark:text-primary-400">
              {t("Browse simulations")}
            </Link>{' '}
            {t("to start one.")}
          </p>
        </RetroCard>
      ) : (
        <div className="space-y-3 retro-stagger">
          {sorted.map((s) => {
            const sim = simulationBySlug[s.simulation_slug];
            const title = simulationLabel(s.simulation_slug, {
              catalogTitle: sim?.title,
              title: s.simulation_title,
            });
            const hasGoalProgress = s.goal_progress.length > 0;
            const openSession = () => router.push(`/sessions/${s.id}`);
            return (
              <div
                key={s.id}
                role="link"
                tabIndex={0}
                onClick={openSession}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openSession();
                  }
                }}
                className="block cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black dark:focus-visible:ring-retro-ink-dark focus-visible:ring-offset-2"
              >
                <RetroCard className="retro-card-interactive">
                  <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-2">
                      <p className="font-semibold text-retro-ink dark:text-retro-ink-dark break-words">
                        {title}
                      </p>
                      {/* Meta pills: hidden if the simulation couldn't be
                          resolved from the catalogue (e.g. it was deleted). */}
                      {sim && (
                        <div className="flex flex-wrap items-center gap-2">
                          {sim.persona_name && (
                            <RetroBadge color="cyan">{sim.persona_name}</RetroBadge>
                          )}
                          <RetroBadge color={difficultyColor(sim.difficulty)}>
                            {t(difficultyLabel(sim.difficulty))}
                          </RetroBadge>
                          {typeof sim.goal_count === 'number' && sim.goal_count > 0 && (
                            <RetroBadge color="purple">
                              {goalCountLabel(sim.goal_count, locale)}
                            </RetroBadge>
                          )}
                        </div>
                      )}
                      <p className="text-xs font-monoRetro text-secondary-600 dark:text-secondary-400">
                        {messageCountLabel(s.message_count, locale)} ·{' '}
                        {formatMessage(t("created {date}"), { date: new Date(s.created_at).toLocaleString(locale) }, locale)} ·{' '}
                        {formatMessage(t("updated {date}"), { date: new Date(s.updated_at).toLocaleString(locale) }, locale)}
                      </p>
                    </div>
                    <div className="flex w-full flex-wrap items-end justify-between gap-4 border-t-2 border-black/10 pt-3 dark:border-retro-ink-dark/20 sm:w-auto sm:shrink-0 sm:items-center sm:justify-end sm:border-t-0 sm:pt-0">
                      {hasGoalProgress && (
                        <GoalProgressSummary
                          align="start"
                          progress={s.goal_progress}
                        />
                      )}
                      <div className="ml-auto flex items-center gap-3">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            router.push(simulationHref(s.simulation_slug));
                          }}
                          title={t("About this simulation")}
                        >
                          {t("About")}
                        </Button>
                        {/* Sibling control (not nested in an anchor). Only shown
                            once the conversation plausibly has a user turn; the
                            report page handles the empty case gracefully. */}
                        {s.message_count >= 2 && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              router.push(`/sessions/${s.id}/report`);
                            }}
                            title={t("View the debrief report for this session")}
                          >
                            {t("Report")}
                          </Button>
                        )}
                        <span
                          aria-hidden
                          className="text-retro-ink dark:text-retro-ink-dark text-xl font-semibold select-none"
                        >
                          →
                        </span>
                      </div>
                    </div>
                  </div>
                </RetroCard>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

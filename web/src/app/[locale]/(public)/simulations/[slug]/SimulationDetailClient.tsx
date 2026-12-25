'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { goalCountLabel, localizedPath, type SiteLocale } from '@/lib/locales';
import { useLocalizedRouter } from '@/lib/use-localized-router';
import React, { useEffect, useRef, useState } from 'react';
import Link from '@/components/layout/LocalizedLink';

import toast from 'react-hot-toast';

import { apiClient, ApiError, isRateLimitError } from '@/lib/api';
import type { SessionSummary, SimulationDetail } from '@/lib/types';
import { useAuth } from '@/contexts/AuthContext';
import { difficultyColor, difficultyLabel } from '@/lib/simulation-meta';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { RetroCard } from '@/components/ui/RetroCard';
import { RetroBadge } from '@/components/ui/RetroBadge';
import { Button } from '@/components/ui/Button';
import { FormErrorAlert } from '@/components/ui/FormErrorAlert';
import { SimulationPortrait } from '@/components/ui/SimulationPortrait';
import { RetroDialog } from '@/components/ui/RetroDialog';

function humanizeCategory(category: string | null | undefined): string | null {
  if (!category) return null;
  return category
    .split('_')
    .map((part) => part.charAt(0) + part.slice(1).toLowerCase())
    .join(' ');
}

function sessionActivityTime(session: SessionSummary): number {
  const updatedAt = new Date(session.updated_at).getTime();
  if (!Number.isNaN(updatedAt)) return updatedAt;
  const createdAt = new Date(session.created_at).getTime();
  return Number.isNaN(createdAt) ? 0 : createdAt;
}

function findLatestSession(sessions: SessionSummary[]): SessionSummary | null {
  let latest: SessionSummary | null = null;
  let latestTime = 0;
  for (const session of sessions) {
    const time = sessionActivityTime(session);
    if (!latest || time > latestTime) {
      latest = session;
      latestTime = time;
    }
  }
  return latest;
}

interface SectionListProps {
  title: string;
  items: string[];
  empty?: string;
}

const SectionList: React.FC<SectionListProps> = ({ title, items, empty }) => {
  if (items.length === 0 && !empty) return null;
  return (
    <div>
      <p className="text-[10px] font-semibold tracking-wider2 text-secondary-600 dark:text-secondary-400 mb-2">
        {title.toUpperCase()}
      </p>
      {items.length === 0 ? (
        <p className="text-sm text-secondary-600 dark:text-secondary-400">
          {empty}
        </p>
      ) : (
        <ul className="list-disc pl-5 space-y-1 text-sm text-retro-ink dark:text-retro-ink-dark">
          {items.map((item, idx) => (
            <li key={`${title}-${idx}`}>{item}</li>
          ))}
        </ul>
      )}
    </div>
  );
};

export function SimulationDetailClient({
  simulation,
  allowStart = true,
}: {
  simulation: SimulationDetail;
  allowStart?: boolean;
}) {
  const t = useTranslate();
  const locale = useLocale();
  const [practiceChoice, setPracticeChoice] = useState<SiteLocale>();
  const practiceLocale = practiceChoice ?? locale;
  const router = useLocalizedRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<unknown>(null);
  const [resumeSession, setResumeSession] = useState<SessionSummary | null>(
    null,
  );
  const startingRef = useRef(false);

  const beginStarting = () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    setStartError(null);
    return true;
  };

  const finishStarting = () => {
    startingRef.current = false;
    setStarting(false);
  };

  const createSessionAndNavigate = async () => {
    try {
      const session = practiceChoice || locale === 'ru'
        ? await apiClient.createSession(simulation.slug, practiceLocale)
        : await apiClient.createSession(simulation.slug);
      router.push(`/sessions/${session.id}`);
    } catch (err) {
      setStartError(err);
      if (!isRateLimitError(err)) {
        const message =
          err instanceof ApiError
            ? err.message
            : err instanceof Error
              ? err.message
              : t("Failed to start session");
        toast.error(message);
      }
      finishStarting();
    }
  };

  const handleStart = async () => {
    if (!authLoading && !isAuthenticated) {
      const next = localizedPath(`/simulations/${encodeURIComponent(simulation.slug)}`, locale);
      router.push(`/register?next=${encodeURIComponent(next)}`);
      return;
    }
    if (!beginStarting()) return;

    let latestSession: SessionSummary | null = null;
    try {
      latestSession = findLatestSession(await apiClient.listSessions());
    } catch {
      latestSession = null;
    }

    if (latestSession?.simulation_slug === simulation.slug && (latestSession.practice_locale ?? 'en') === practiceLocale) {
      setResumeSession(latestSession);
      finishStarting();
      return;
    }

    await createSessionAndNavigate();
  };

  const handleReturnToPreviousSession = () => {
    if (!resumeSession || startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    router.push(`/sessions/${resumeSession.id}`);
  };

  const handleStartNewSession = async () => {
    setResumeSession(null);
    if (!beginStarting()) return;
    await createSessionAndNavigate();
  };

  const handleCloseResumeDialog = () => {
    if (startingRef.current) return;
    setResumeSession(null);
  };

  const personaCategory = humanizeCategory(simulation.persona_category);
  const hasSuccessCriteria =
    simulation.success_criteria.communication.length > 0 ||
    simulation.success_criteria.problem_solving.length > 0 ||
    simulation.success_criteria.emotional.length > 0;

  return (
    <div className="max-w-4xl mx-auto space-y-6 pt-2 pb-3 sm:pt-0 sm:pb-4 retro-fade-in">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <Link href="/simulations">
          <Button variant="ghost" size="sm">
            {t("← All simulations")}
          </Button>
        </Link>
        <span className="text-xs font-monoRetro text-secondary-600 dark:text-secondary-400">
          {simulation.slug}
        </span>
      </div>

      <RetroCard>
        <div className="space-y-5">
          <SimulationPortrait
            simulation={simulation}
            priority
            sizes="(max-width: 768px) 100vw, 768px"
          />

          <div className="space-y-2">
            <h1 className="text-2xl sm:text-3xl font-semibold text-retro-ink dark:text-retro-ink-dark">
              {simulation.title}
            </h1>
            <p className="text-sm font-monoRetro text-secondary-600 dark:text-secondary-400">
              {locale === 'ru' ? 'Собеседник' : 'with'}{' '}
              <span className="font-semibold text-retro-ink dark:text-retro-ink-dark">
                {simulation.persona_name}
              </span>
              {!simulation.participants?.length && simulation.persona_role && (
                <span className="text-secondary-600 dark:text-secondary-400">
                  {' '}
                  - {simulation.persona_role}
                </span>
              )}
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <RetroBadge color={difficultyColor(simulation.difficulty)}>
              {t(difficultyLabel(simulation.difficulty))}
            </RetroBadge>
            {typeof simulation.estimated_duration_minutes === 'number' && (
              <RetroBadge color="default">
                ~{simulation.estimated_duration_minutes} {locale === 'ru' ? 'мин' : 'min'}
              </RetroBadge>
            )}
            {simulation.conversation_goals.length > 0 && (
              <RetroBadge color="purple">
                {goalCountLabel(simulation.conversation_goals.length, locale)}
              </RetroBadge>
            )}
            {personaCategory && (
              <RetroBadge color="indigo">{t(personaCategory)}</RetroBadge>
            )}
          </div>

          {simulation.description && (
            <p className="text-base text-retro-ink dark:text-retro-ink-dark">
              {simulation.description}
            </p>
          )}

          {simulation.scenario && (
            <div className="border-l-4 border-black dark:border-retro-ink-dark pl-4 py-1 bg-retro-paper dark:bg-retro-surface-dark/40">
              <p className="text-[10px] font-semibold tracking-wider2 text-secondary-600 dark:text-secondary-400 mb-1">
                {t("SCENARIO")}
              </p>
              <p className="text-sm text-retro-ink dark:text-retro-ink-dark">
                {simulation.scenario}
              </p>
            </div>
          )}

          {allowStart && isAuthenticated && (
            <label className="inline-flex flex-wrap items-center gap-2 text-sm font-semibold">
              {locale === 'ru' ? 'Язык разговора' : 'Practice language'}
              <select
                className="retro-input"
                value={practiceLocale}
                onChange={event => setPracticeChoice(event.target.value === 'ru' ? 'ru' : 'en')}
              >
                <option value="en" lang="en">English</option>
                <option value="ru" lang="ru">Русский</option>
              </select>
            </label>
          )}
          <div className="flex flex-wrap gap-3 pt-2">
            {allowStart ? (
              <>
                <Button variant="primary" isLoading={starting} onClick={handleStart}>
                  {!authLoading && !isAuthenticated ? t("Sign up to start") : t("Start session")}
                </Button>
                <Link href="/simulations"><Button variant="outline" disabled={starting}>{t("Cancel")}</Button></Link>
              </>
            ) : (
              <div className="space-y-3">
                <Link href="/sessions"><Button variant="outline">{t("Back to sessions")}</Button></Link>
                <p className="text-sm text-secondary-600 dark:text-secondary-400">{t("Start new attempts using this simulation’s private link.")}</p>
              </div>
            )}
          </div>

          <FormErrorAlert
            error={startError}
            fallbackTitle={t("Couldn't start session")}
            rateLimitTitle={t("Session limit reached")}
            rateLimitMessage={(waitHint) => (
              <>
                {t("You've hit the new-session quota. Every chat spins up a live coaching agent, so we cap how many you can start in a short window - please try again")} {waitHint}.
              </>
            )}
          />
        </div>
      </RetroCard>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {simulation.objectives.length > 0 && (
          <RetroCard title={t("Objectives")}>
            <SectionList title="" items={simulation.objectives} />
          </RetroCard>
        )}

        {simulation.skills_to_learn.length > 0 && (
          <RetroCard title={t("Skills you'll practice")}>
            <div className="flex flex-wrap gap-2">
              {simulation.skills_to_learn.map((skill) => (
                <RetroBadge key={skill} color="teal">
                  {skill}
                </RetroBadge>
              ))}
            </div>
          </RetroCard>
        )}
      </div>

      {hasSuccessCriteria && (
        <RetroCard title={t("How you'll be evaluated")}>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            <SectionList
              title={t("Communication")}
              items={simulation.success_criteria.communication}
            />
            <SectionList
              title={t("Problem solving")}
              items={simulation.success_criteria.problem_solving}
            />
            <SectionList
              title={t("Emotional")}
              items={simulation.success_criteria.emotional}
            />
          </div>
        </RetroCard>
      )}

      {simulation.conversation_goals.length > 0 && (
        <RetroCard
          title={t("Conversation goals")}
          subtitle={
            <span>
              {t("Work through these in roughly this order during the session.")}
            </span>
          }
        >
          <ol className="space-y-4 retro-stagger">
            {simulation.conversation_goals.map((goal) => (
              <li
                key={goal.goal_number}
                className="border-2 border-black dark:border-retro-ink-dark p-4 shadow-retro-2 dark:shadow-retro-dark-2 bg-white dark:bg-retro-surface-dark"
              >
                <div className="flex items-start gap-3 flex-wrap">
                  <RetroBadge color="yellow">
                    {t("Goal")} {goal.goal_number}
                  </RetroBadge>
                  <h4 className="font-semibold text-retro-ink dark:text-retro-ink-dark flex-1">
                    {goal.title}
                  </h4>
                  {goal.is_optional && (
                    <RetroBadge color="default">{t("Optional")}</RetroBadge>
                  )}
                </div>
                <p className="mt-2 text-sm text-retro-ink dark:text-retro-ink-dark">
                  {goal.description}
                </p>
                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                  <SectionList
                    title={t("Key behaviors")}
                    items={goal.key_behaviors}
                  />
                  <SectionList
                    title={t("What success looks like")}
                    items={goal.success_indicators}
                  />
                </div>
              </li>
            ))}
          </ol>
        </RetroCard>
      )}

      {simulation.tags.length > 0 && (
        <div className="flex flex-wrap gap-2 pt-2">
          {simulation.tags.map((tag) => (
            <span
              key={tag}
              className="text-xs font-monoRetro text-secondary-600 dark:text-secondary-400"
            >
              #{tag}
            </span>
          ))}
        </div>
      )}
      <RetroDialog
        open={resumeSession !== null}
        onClose={handleCloseResumeDialog}
        title={t("Continue your latest session?")}
      >
        <div className="space-y-5">
          <p className="text-sm text-retro-ink dark:text-retro-ink-dark">
            {t("Your latest session is already")}{' '}
            <span className="font-semibold">{simulation.title}</span>.{' '}
            {locale === 'ru' ? 'Вернитесь к разговору или начните новую сессию.' : "You can return to that conversation, or start a new one if you're sure."}
          </p>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
            <Button
              variant="outline"
              onClick={handleStartNewSession}
              isLoading={starting}
            >
              {t("Start a new one")}
            </Button>
            <Button
              variant="primary"
              onClick={handleReturnToPreviousSession}
              disabled={starting}
            >
              {t("Return to previous session")}
            </Button>
          </div>
        </div>
      </RetroDialog>
    </div>
  );
}

/** Private provider details use the authenticated browser API, never the public cache. */
export function PrivateSimulationDetailClient({ slug }: { slug: string }) {
  const t = useTranslate();
  const [loaded, setLoaded] = useState<{ slug: string; simulation?: SimulationDetail; error?: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiClient.getSimulation(slug).then((simulation) => {
      if (!cancelled) setLoaded({ slug, simulation });
    }).catch((error: unknown) => {
      if (!cancelled) setLoaded({ slug, error: error instanceof Error ? error.message : t("This simulation is not available.") });
    });
    return () => { cancelled = true; };
  }, [slug, t]);
  if (loaded?.slug !== slug) return <div className="flex min-h-[50vh] items-center justify-center"><LoadingSpinner size="lg" /></div>;
  if (!loaded.simulation) return <RetroCard title={t("Simulation unavailable")}><p role="alert" className="mb-4 text-sm">{loaded.error}</p><Link href="/sessions" className="underline">{t("Back to sessions")}</Link></RetroCard>;
  return <SimulationDetailClient simulation={loaded.simulation} allowStart={false} />;
}

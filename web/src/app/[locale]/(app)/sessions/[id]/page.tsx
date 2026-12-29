'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { formatMessage, localeSettings, messageCountLabel, siteLocale } from '@/lib/locales';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from '@/components/layout/LocalizedLink';
import { useParams } from 'next/navigation';
import toast from 'react-hot-toast';

import { QuotaNotice, isQuotaError } from '@/components/billing/QuotaNotice';
import { simulationLabel } from '@/extensions';
import { apiClient } from '@/lib/api';
import { dropPersistedPrefix } from '@/lib/chat-batch';
import type {
  AssistantMessage,
  GoalProgress,
  GoalStatus,
  SessionDetail,
  SimulationDetail,
  SimulationGoal,
} from '@/lib/types';
import { SITE_NAME } from '@/lib/seo';
import { difficultyColor, difficultyLabel } from '@/lib/simulation-meta';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { RetroCard } from '@/components/ui/RetroCard';
import { RetroPanel } from '@/components/ui/RetroPanel';
import { RetroAlert, RetroBadge } from '@/components/ui/RetroBadge';
import { Button } from '@/components/ui/Button';
import { RetroDialog } from '@/components/ui/RetroDialog';
import { ChatTranscript } from '@/components/chat/ChatTranscript';
import { ChatComposer } from '@/components/chat/ChatComposer';
import {
  GoalProgressChips,
  GoalProgressSummary,
} from '@/components/chat/GoalProgressTracker';
import { VoiceCallButton } from '@/components/voice/VoiceCallButton';
import { VoiceCallSurface } from '@/components/voice/VoiceCallSurface';
import { isVoiceEnabledClientSide } from '@/lib/voice';

// Grace window before the typing indicator appears in the gap after a
// rendered bubble. A follow-up-free turn finishes its post-message
// bookkeeping (analysis, goal evaluation) and emits `done` within roughly
// a second of the last bubble, so with a ~1s delay the dots never flash
// on single-message turns — while a turn that IS generating follow-ups
// keeps the stream open long enough for the dots to appear and stay.
const GAP_TYPING_INDICATOR_DELAY_MS = 1000;

// After End call the worker is still writing the tail (it drains speech,
// then one last turn). That can outlast a short backoff, so the open chat
// keeps loading the session until the tail is in, or this long has passed.
const VOICE_SETTLE_INTERVAL_MS = 2000;
const VOICE_SETTLE_MAX_MS = 180000;

// Sleep for `ms`, resolving early if `signal` is aborted. Used to simulate
// the persona's typing pause between burst messages without leaving a dead
// timer running when the user starts another turn.
function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function normalizeGoalStatus(status: unknown): GoalStatus {
  if (status === 'in_progress' || status === 'achieved') return status;
  return 'not_started';
}

function goalProgressByNumber(progress: GoalProgress[]): Map<number, GoalProgress> {
  const byNumber = new Map<number, GoalProgress>();
  for (const goal of progress) {
    if (typeof goal.goalNumber === 'number') {
      byNumber.set(goal.goalNumber, goal);
    }
  }
  return byNumber;
}

function goalTitle(
  goalNumber: number,
  progress: GoalProgress[],
  goals: SimulationGoal[] | undefined,
): string | undefined {
  const catalogueGoal = goals?.find((goal) => goal.goal_number === goalNumber);
  if (catalogueGoal?.title) return catalogueGoal.title;

  const progressGoal = progress.find((goal) => goal.goalNumber === goalNumber);
  if (typeof progressGoal?.title === 'string' && progressGoal.title.length > 0) {
    return progressGoal.title;
  }

}

function goalStatusRank(status: GoalStatus): number {
  if (status === 'achieved') return 2;
  if (status === 'in_progress') return 1;
  return 0;
}

function goalStatusTransitions(
  previous: GoalProgress[],
  next: GoalProgress[],
  goals: SimulationGoal[] | undefined,
) {
  const previousByNumber = goalProgressByNumber(previous);
  return next
    .filter((goal) => typeof goal.goalNumber === 'number')
    .map((goal) => {
      const nextStatus = normalizeGoalStatus(goal.status);
      const previousStatus = normalizeGoalStatus(
        previousByNumber.get(goal.goalNumber)?.status,
      );
      return {
        goalNumber: goal.goalNumber,
        title: goalTitle(goal.goalNumber, next, goals),
        previousStatus,
        nextStatus,
      };
    })
    .filter(
      (change) =>
        (change.nextStatus === 'in_progress' ||
          change.nextStatus === 'achieved') &&
        goalStatusRank(change.nextStatus) > goalStatusRank(change.previousStatus),
    );
}

function allGoalsAchieved(
  progress: GoalProgress[],
  goals: SimulationGoal[] | undefined,
): boolean {
  const progressByNumber = goalProgressByNumber(progress);
  if (goals && goals.length > 0) {
    return goals.every(
      (goal) =>
        normalizeGoalStatus(progressByNumber.get(goal.goal_number)?.status) ===
        'achieved',
    );
  }

  return (
    progress.length > 0 &&
    progress.every((goal) => normalizeGoalStatus(goal.status) === 'achieved')
  );
}

export default function SessionDetailPage() {
  const t = useTranslate();
  const locale = useLocale();
  const params = useParams<{ id: string }>();
  const sessionId = params.id;

  const [session, setSession] = useState<SessionDetail | null>(null);
  // Catalogue entry for this session's simulation. Used to show the full
  // title and metadata pills in the header instead of just the raw slug.
  const [simulation, setSimulation] = useState<SimulationDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [quotaError, setQuotaError] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Optimistic echo of the message(s) the user sent for the current turn.
  // Holds more than one entry when the user fires additional messages while
  // the persona is still replying — the in-flight turn is then abandoned and
  // re-run with the whole batch (each entry persists as its own bubble).
  // Cleared when the server replaces local state (via `done` or a refetch).
  const [pendingHumans, setPendingHumans] = useState<string[]>([]);
  // True between "send pressed" and "first AI chunk arrives" — drives the
  // typing indicator.
  const [isWaiting, setIsWaiting] = useState(false);
  const [streamingAssistant, setStreamingAssistant] = useState<AssistantMessage | null>(null);
  // Already-delivered AI messages from the current burst, rendered as
  // individual bubbles between `session.messages` and the in-flight
  // streamingAssistant bubble. We commit each prior message here as soon as
  // the next one starts so the typing indicator can appear in the gap.
  const [committedBurst, setCommittedBurst] = useState<AssistantMessage[]>([]);
  // AI bubbles from an interrupted turn. They are already persisted
  // server-side (the API persists each streamed message before forwarding
  // it), so they must survive the turn switch — the next turn's `done`
  // would otherwise replace the transcript with one that never contained
  // them. Cleared once a refetch/`done` lands them in `session.messages`.
  const [keptBurst, setKeptBurst] = useState<AssistantMessage[]>([]);
  // Nudge auto-polling control:
  // - `permanentlyDisabled` flips on when the server says `nudges_disabled`
  //   (the persona opted out). Never resumes for this session.
  // - `pausedUntilHumanReply` flips on for `budget_exhausted` and clears on
  //   the next `handleSend`, since a human reply resets the server-side budget.
  const [nudgesPermanentlyDisabled, setNudgesPermanentlyDisabled] = useState(false);
  const [nudgesPausedUntilHumanReply, setNudgesPausedUntilHumanReply] = useState(false);
  const [goalsExpanded, setGoalsExpanded] = useState(false);
  const [completionDialogOpen, setCompletionDialogOpen] = useState(false);

  // Voice mode — `inCall` flips on while a LiveKit room is active. The
  // chat surface is hidden in this state so the user has an
  // unambiguous "I'm in a call" mode. `voiceAvailable` derives from
  // both the build-time kill switch and a session-level guard (we
  // don't show the button on a still-loading or errored session).
  const [inCall, setInCall] = useState(false);
  const [startingCall, setStartingCall] = useState(false);
  const isGroup = (session?.participants?.length ?? 0) > 1;
  const castName = isGroup ? session?.participants?.map((p) => p.name).join(" & ") : simulation?.persona_name;
  const voiceAvailable = isVoiceEnabledClientSide() && session !== null && !isGroup && localeSettings[siteLocale(session.practice_locale)].voice;

  const abortRef = useRef<AbortController | null>(null);
  // Synchronous mirror of `pendingHumans` — `handleSend` needs the current
  // batch in the same tick it appends to it (React state reads are stale
  // inside the same event handler).
  const pendingHumansRef = useRef<string[]>([]);
  // Same-tick mirrors of the in-flight AI bubbles, read by `handleSend`
  // when it interrupts a streaming turn.
  const committedBurstRef = useRef<AssistantMessage[]>([]);
  const streamingAssistantRef = useRef<AssistantMessage | null>(null);
  // True while a turn stream is in flight — distinguishes an interrupt
  // (keep already-shown bubbles, refetch, dedupe the batch) from a fresh
  // send. Stored as a ref because `handleSend` reads it in the same tick
  // the previous send's state updates may not have flushed yet.
  const streamActiveRef = useRef(false);
  // Generation counter guarding the post-call settle polls (see
  // `handleCallEnded`): bumped on each call end (only the newest loop
  // survives), on call start, and on unmount / session switch.
  const voiceSettleRef = useRef(0);
  // Busy flag read *inside* the nudge-polling interval. Stored as a ref so the
  // interval doesn't get torn down & recreated on every streaming chunk.
  const busyRef = useRef(false);
  const sessionRef = useRef<SessionDetail | null>(null);
  const simulationGoalsRef = useRef<SimulationGoal[] | undefined>(undefined);

  const applySessionUpdate = useCallback(
    (nextSession: SessionDetail, options?: { notify?: boolean }) => {
      const notify = options?.notify ?? true;
      const previousSession = sessionRef.current;
      const goals = simulationGoalsRef.current;

      if (notify && previousSession) {
        for (const change of goalStatusTransitions(
          previousSession.goal_progress,
          nextSession.goal_progress,
          goals,
        )) {
          const title = change.title ?? `${t("Goal")} ${change.goalNumber.toLocaleString(locale)}`;
          if (change.nextStatus === 'achieved') {
            toast.success(formatMessage(t("Goal achieved: {title}"), { title }, locale));
          } else {
            toast(formatMessage(t("Goal in progress: {title}"), { title }, locale), { icon: '●' });
          }
        }

        const previousCompletionAlreadyKnown =
          allGoalsAchieved(previousSession.goal_progress, goals) &&
          ((goals?.length ?? 0) > 0 ||
            previousSession.goal_progress.length >=
              nextSession.goal_progress.length);

        if (
          !previousCompletionAlreadyKnown &&
          allGoalsAchieved(nextSession.goal_progress, goals)
        ) {
          setCompletionDialogOpen(true);
        }
      }

      sessionRef.current = nextSession;
      setSession(nextSession);
    },
    [locale, t],
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const detail = await apiClient.getSession(sessionId);
        if (cancelled) return;
        applySessionUpdate(detail, { notify: false });
        // Fetch the matching simulation after we know the slug. Run it in
        // the background — a missing or failed lookup just degrades the
        // header to slug-only and must not block rendering the chat.
        apiClient
          .getSimulation(detail.simulation_slug, detail.practice_locale ?? 'en')
          .then((sim) => {
            if (!cancelled) {
              simulationGoalsRef.current = sim.conversation_goals;
              setSimulation(sim);
            }
          })
          .catch(() => {
            // Swallow: the header will fall back to the raw slug.
          });
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t("Failed to load session"));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      abortRef.current?.abort();
      // Cancel any post-call settle polling still running for this session.
      voiceSettleRef.current += 1;
    };
  }, [applySessionUpdate, sessionId, t]);

  useEffect(() => {
    document.title = simulation?.title
      ? `${formatMessage(t("{title} Session"), { title: simulation.title }, locale)} | ${SITE_NAME}`
      : `${t("Session")} | ${SITE_NAME}`;
  }, [locale, simulation?.title, t]);

  useEffect(() => {
    simulationGoalsRef.current = simulation?.conversation_goals;
  }, [simulation?.conversation_goals]);

  // Keep `busyRef` current so the nudge-polling interval below can read it
  // without re-subscribing on every streaming chunk.
  useEffect(() => {
    busyRef.current = sending || isWaiting || streamingAssistant !== null;
  }, [sending, isWaiting, streamingAssistant]);

  // Same-tick mirrors of the in-flight AI bubbles for `handleSend`'s
  // interrupt path (state reads would be stale inside its event handler).
  useEffect(() => {
    committedBurstRef.current = committedBurst;
  }, [committedBurst]);
  useEffect(() => {
    streamingAssistantRef.current = streamingAssistant;
  }, [streamingAssistant]);

  // Inactivity-nudge auto-polling.
  //
  // The `api` service uses a pull model: it only fires a nudge when the client
  // sends `POST /sessions/:id/nudge`, and decides idempotently whether the
  // persona's `inactivityNudgeDelaySec` window has elapsed. Without this
  // ticker, the user never receives inactivity messages.
  //
  // Polling only runs when:
  //   - the persona has nudges enabled (`max_inactivity_nudges > 0`)
  //   - nothing is in-flight (checked via `busyRef` inside the tick, so the
  //     interval doesn't churn during streaming)
  //   - we haven't hit a terminal skip reason:
  //       * `nudges_disabled` → persona opted out, stop forever
  //       * `budget_exhausted` → stop until the next human reply resets budget
  const nudgesEnabled =
    session !== null &&
    session.session_config.max_inactivity_nudges !== null &&
    session.session_config.max_inactivity_nudges > 0;

  useEffect(() => {
    if (!nudgesEnabled) return;
    if (nudgesPermanentlyDisabled) return;
    if (nudgesPausedUntilHumanReply) return;
    // Don't poll while a voice call is live: the agent-voice worker owns
    // the conversation in that mode, and a background nudge would append
    // stray persona turns mid-call. The effect re-runs (and resumes
    // polling) when `inCall` flips back to false.
    if (inCall) return;

    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      if (busyRef.current) return;
      try {
        const res = await apiClient.nudge(sessionId);
        if (cancelled) return;
        if (res.nudged) {
          applySessionUpdate(res.session);
        } else if (res.reason === 'nudges_disabled') {
          setNudgesPermanentlyDisabled(true);
        } else if (res.reason === 'budget_exhausted') {
          setNudgesPausedUntilHumanReply(true);
        }
        // `not_enough_idle` / `no_human_activity` / `agent_silent` → keep polling.
      } catch {
        // Swallow transient errors; a toast per missed tick would be noise.
      }
    };

    // Fire once immediately so a freshly-loaded session checks in without
    // waiting a full interval, then keep polling every 5s.
    void tick();
    const id = setInterval(tick, 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [
    sessionId,
    applySessionUpdate,
    nudgesEnabled,
    nudgesPermanentlyDisabled,
    nudgesPausedUntilHumanReply,
    inCall,
  ]);

  const runStream = useCallback(
    async (
      stream: AsyncGenerator<
        | {
            type: 'message';
            data: {
              role?: string;
              content?: string;
              typing_delay_sec?: number;
              is_followup?: boolean;
            } & Record<string, unknown>;
          }
        | { type: 'done'; data: { session?: SessionDetail } & Record<string, unknown> }
        | { type: 'error'; data: { message: string; code?: string } },
        void,
        void
      >,
      signal: AbortSignal,
    ) => {
      // Local mirror of `committedBurst` so the paced loop has synchronous
      // access (React state updates are async and can't be read back in
      // the same tick).
      const localBurst: AssistantMessage[] = [];
      let currentStreaming: AssistantMessage | null = null;
      // Typing-indicator control for the gap after a rendered bubble. The
      // dots appear only after a short delay — a turn with no follow-ups
      // emits `done` inside that window, so the indicator never flashes
      // there — but once shown they stay up while the stream is open.
      let gapDotsVisible = false;
      let gapTimer: ReturnType<typeof setTimeout> | null = null;
      const clearGapTimer = () => {
        if (gapTimer !== null) {
          clearTimeout(gapTimer);
          gapTimer = null;
        }
      };
      try {
        for await (const event of stream) {
          if (event.type === 'message') {
            const role = (event.data.role as string | undefined) ?? 'ai';
            const content = (event.data.content as string | undefined) ?? '';
            if (role !== 'ai' || !content) continue;

            clearGapTimer();

            // Follow-up within a burst: commit the previously-streamed
            // message as its own bubble, then show the typing indicator for
            // the agent-hinted `typing_delay_sec` before revealing this one.
            if (currentStreaming !== null) {
              localBurst.push(currentStreaming);
              setCommittedBurst([...localBurst]);
              currentStreaming = null;
              setStreamingAssistant(null);
              setIsWaiting(true);
              gapDotsVisible = true;

              const rawDelay =
                typeof event.data.typing_delay_sec === 'number'
                  ? event.data.typing_delay_sec
                  : 0;
              // Cap at 6s so a pathological agent config can't freeze the UI,
              // and floor at 400ms so the indicator is visible even when the
              // hint is ~0 (still a real person "sending" another message).
              const delayMs = Math.min(
                Math.max(rawDelay * 1000, 400),
                6000,
              );
              await waitWithAbort(delayMs, signal);
              if (signal.aborted) return;
            }

            currentStreaming = {
              content,
              event_id: typeof event.data.event_id === 'string' ? event.data.event_id : undefined,
              actor_id: typeof event.data.actor_id === 'string' ? event.data.actor_id : undefined,
              actor_name: typeof event.data.actor_name === 'string' ? event.data.actor_name : undefined,
            };
            setStreamingAssistant(currentStreaming);
            if (gapDotsVisible) {
              // Already shown (typing pause or fired gap timer) — keep the
              // dots rendering while the stream is open.
              setIsWaiting(true);
            } else {
              // First bubble of the turn: the initial-wait dots are
              // consumed. They come back only if the turn is still
              // producing (follow-up generation) once the grace window
              // elapses — otherwise `done` beats the timer and no
              // trailing dots appear.
              setIsWaiting(false);
              gapTimer = setTimeout(() => {
                gapTimer = null;
                if (signal.aborted) return;
                gapDotsVisible = true;
                setIsWaiting(true);
              }, GAP_TYPING_INDICATOR_DELAY_MS);
            }
          } else if (event.type === 'done') {
            clearGapTimer();
            if (event.data.session) {
              applySessionUpdate(event.data.session);
            }
            setCommittedBurst([]);
            setStreamingAssistant(null);
            // The authoritative transcript now contains everything an
            // interrupted turn left in keptBurst.
            setKeptBurst([]);
            // The turn is committed — the batch is now part of the
            // persisted transcript.
            pendingHumansRef.current = [];
            setPendingHumans([]);
            setIsWaiting(false);
            return;
          } else if (event.type === 'error') {
            const err = new Error(event.data.message);
            err.name =
              event.data.code === 'TURN_CONFLICT'
                ? 'TurnConflictError'
                : err.name;
            throw err;
          }
        }
        // stream ended without a `done` event — fall back to a refetch.
        const latest = await apiClient.getSession(sessionId);
        applySessionUpdate(latest);
      } finally {
        // The gap timer must never fire into a superseded turn, so it is
        // cleared even on the abort path — unlike the state cleanup below,
        // which the newer send owns.
        clearGapTimer();
        // Skip cleanup when a newer send superseded this stream — the new
        // turn owns the pending bubbles and streaming state now.
        if (!signal.aborted) {
          setCommittedBurst([]);
          setStreamingAssistant(null);
          pendingHumansRef.current = [];
          setPendingHumans([]);
          setIsWaiting(false);
        }
      }
    },
    [applySessionUpdate, sessionId],
  );

  const handleSend = useCallback(
    async (content: string) => {
      setSending(true);
      // Compose the turn: any messages already awaiting a reply plus this
      // one.
      let batch = [...pendingHumansRef.current, content];
      pendingHumansRef.current = batch;
      setPendingHumans(batch);
      setIsWaiting(true);
      // A human reply resets the server-side nudge budget, so re-arm polling.
      setNudgesPausedUntilHumanReply(false);

      // Claim the turn BEFORE any await: a second send landing mid-refetch
      // must see a stream as in-flight (and supersede this one) rather than
      // take the fresh-send path on stale state.
      const interrupted = streamActiveRef.current;
      const previous = abortRef.current;
      const abort = new AbortController();
      abortRef.current = abort;
      streamActiveRef.current = true;

      if (interrupted) {
        // Interrupt: a turn is still streaming. Everything it already
        // delivered is already persisted server-side (the API persists each
        // message before forwarding it), so keep those bubbles on screen —
        // the next turn's `done` would otherwise wipe them with a
        // transcript that never contained them. Then stop the old turn and
        // re-run the graph on the full transcript.
        const kept = [
          ...committedBurstRef.current,
          ...(streamingAssistantRef.current !== null
            ? [streamingAssistantRef.current]
            : []),
        ];
        if (kept.length > 0) {
          setKeptBurst((prev) => [...prev, ...kept]);
        }
        setCommittedBurst([]);
        setStreamingAssistant(null);
        previous?.abort();
        // Reconcile with the authoritative transcript: kept bubbles land in
        // `session.messages` at the right position, and any humans the
        // aborted turn already persisted drop out of the batch so they are
        // not sent (and persisted) twice.
        try {
          const latest = await apiClient.getSession(sessionId);
          applySessionUpdate(latest, { notify: false });
          setKeptBurst([]);
          batch = dropPersistedPrefix(batch, latest.messages);
          pendingHumansRef.current = batch;
          setPendingHumans(batch);
        } catch {
          // Refetch failed — proceed with the optimistic batch. The
          // expected-message-count precondition turns a real divergence
          // into a cheap TURN_CONFLICT before any generation happens.
        }
      } else {
        previous?.abort();
      }

      try {
        const stream = apiClient.streamMessage(
          sessionId,
          batch,
          abort.signal,
          sessionRef.current?.messages.length,
        );
        await runStream(stream, abort.signal);
      } catch (err) {
        if ((err as Error).name === 'AbortError' || abort.signal.aborted) {
          // Superseded by a newer send (or unmount) — the new turn owns
          // the pending state.
          return;
        }
        if ((err as Error).name === 'TurnConflictError') {
          // A concurrent writer committed first. Refresh, drop whatever the
          // transcript already has, and retry once with what remains.
          try {
            const latest = await apiClient.getSession(sessionId);
            applySessionUpdate(latest, { notify: false });
            setKeptBurst([]);
            batch = dropPersistedPrefix(batch, latest.messages);
            // runStream's finally already cleared the pending state (it ran
            // to completion once the conflict error propagated). Rehydrate
            // it with the batch we're about to retry so the optimistic
            // bubbles stay visible and a handleSend fired mid-retry still
            // sees these messages in pendingHumansRef.
            pendingHumansRef.current = batch;
            setPendingHumans(batch);
            if (batch.length === 0) {
              // Everything we wanted to say is already persisted — nothing
              // to re-run.
              setIsWaiting(false);
              return;
            }
            setIsWaiting(true);
            const retry = apiClient.streamMessage(
              sessionId,
              batch,
              abort.signal,
              latest.messages.length,
            );
            await runStream(retry, abort.signal);
            return;
          } catch (retryErr) {
            if (
              (retryErr as Error).name === 'AbortError' ||
              abort.signal.aborted
            ) {
              return;
            }
            err = retryErr;
          }
        }
        // Drop the optimistic bubbles so the composer can re-populate for retry.
        pendingHumansRef.current = [];
        setPendingHumans([]);
        setIsWaiting(false);
        const message =
          err instanceof Error ? err.message : t("Failed to send message");
        if (isQuotaError(err)) setQuotaError(err);
        else toast.error(message);
        throw err;
      } finally {
        // Only the newest send clears the busy flag — an older superseded
        // call returning must not mark the active stream as idle.
        if (abortRef.current === abort) {
          setSending(false);
          streamActiveRef.current = false;
        }
      }
    },
    [applySessionUpdate, runStream, sessionId, t],
  );

  const handleStartCall = useCallback(() => {
    // Cancel any post-call settle polling still running from a previous
    // call — the new call owns the surface now, and its own call end
    // re-arms the polling when it finishes.
    voiceSettleRef.current += 1;
    // Optimistically flip into call mode so the surface mounts and
    // can call /voice/start itself; the surface handles errors and
    // calls back through `onCallEnded` to flip us back if anything
    // fails before we get a live LiveKit connection.
    setQuotaError(null);
    setStartingCall(true);
    setInCall(true);
    // Cancel any in-flight chat stream so we don't get text-mode
    // bubbles arriving while the call is up.
    abortRef.current?.abort();
    setStartingCall(false);
  }, []);

  const handleCallEnded = useCallback(async (failure?: unknown) => {
    if (isQuotaError(failure)) setQuotaError(failure);
    setInCall(false);
    // Only the newest call end's settle loop survives.
    const settleGeneration = ++voiceSettleRef.current;

    // Refetch the session so any persona turns that happened during
    // the call (persisted by the agent-voice worker) show up in the
    // chat transcript as soon as we go back to text mode.
    const reconcile = async (): Promise<void> => {
      try {
        const latest = await apiClient.getSession(sessionId);
        if (settleGeneration !== voiceSettleRef.current) return;
        // A text turn started after the call owns the transcript now —
        // its `done` applies the authoritative session, so a late voice
        // poll must not interleave with its optimistic bubbles.
        if (streamActiveRef.current) return;
        const previous = sessionRef.current;
        if (previous !== null) {
          const grew = latest.messages.length > previous.messages.length;
          // A newer snapshot already landed (e.g. a nudge fired between
          // polls) — never regress the transcript. A longer transcript
          // always wins: the tail can land with an older timestamp if
          // hangup stamped `updated_at` after the worker's write.
          if (!grew && latest.updated_at < previous.updated_at) return;
          // Nothing persisted since the last apply — skip the no-op
          // re-render. (`updated_at` bumps on every committed turn.)
          if (
            !grew &&
            latest.updated_at === previous.updated_at &&
            latest.messages.length === previous.messages.length
          ) {
            return;
          }
        }
        applySessionUpdate(latest, { notify: false });
        // A text turn abandoned by the call left its in-flight bubbles in
        // local state; the refetched transcript is authoritative now (its
        // partials were persisted incrementally). Keep only the humans that
        // never persisted as pending — they ride along with the next send.
        // No turn is in flight, so the typing indicator stays off.
        setCommittedBurst([]);
        setStreamingAssistant(null);
        setKeptBurst([]);
        const rest = dropPersistedPrefix(pendingHumansRef.current, latest.messages, false);
        pendingHumansRef.current = rest;
        setPendingHumans(rest);
        setIsWaiting(false);
      } catch {
        // Ignore — the settle polls below (and the next normal action)
        // keep retrying.
      }
    };

    // Immediate refetch — picks up every turn already committed.
    const started = Date.now();
    await reconcile();

    // The worker's final save can take a minute after hangup. Keep
    // pulling until it lands so the open chat fills in on its own.
    while (Date.now() - started < VOICE_SETTLE_MAX_MS) {
      await new Promise((resolve) => setTimeout(resolve, VOICE_SETTLE_INTERVAL_MS));
      if (settleGeneration !== voiceSettleRef.current) return;
      await reconcile();
    }
  }, [applySessionUpdate, sessionId]);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[50vh]">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (error || !session) {
    return (
      <div className="space-y-4">
        <RetroAlert tone="error" title={t("Session unavailable")}>
          {error ?? t("Unknown error")}
        </RetroAlert>
        <Link
          href="/sessions"
          className="underline text-primary-600 dark:text-primary-400"
        >
          {t("Back to sessions")}
        </Link>
      </div>
    );
  }

  const isOpenConversation = session?.assessment_mode === 'open';
  const hasTrackedGoals = !isOpenConversation && (
    session.goal_progress.length > 0 ||
    (simulation?.conversation_goals.length ?? 0) > 0);

  return (
    <div className="h-full min-h-0 flex flex-col gap-4 pr-[10px] sm:pr-0 retro-fade-in">
      <RetroCard
        className="shrink-0"
        headerClassName="!px-3 !py-3 sm:!px-6 sm:!py-4 gap-3"
        bodyClassName={goalsExpanded ? '!block !p-3 lg:!p-6' : 'hidden lg:block'}
        title={
          // Pills live inline *before* the title so the header's first row
          // immediately communicates "who you're talking to + how hard it
          // is" alongside the scenario name.
          <span className="flex flex-wrap items-center gap-2 text-lg leading-tight max-[400px]:text-base sm:text-xl">
            {simulation?.persona_name && (
              <RetroBadge color="cyan">{castName}</RetroBadge>
            )}
            {simulation && (
              <RetroBadge color={difficultyColor(simulation.difficulty)}>
                {t(difficultyLabel(simulation.difficulty))}
              </RetroBadge>
            )}
            {session.evaluation_pending && (
              <RetroBadge color="yellow">{t("Feedback pending — retries next turn")}</RetroBadge>
            )}
            {/* Below 400px (e.g. iPhone SE) put the title on its own line so
                it isn't clipped beside the persona/difficulty pills. */}
            <span className="min-w-0 break-words max-[400px]:basis-full">
              {simulationLabel(session.simulation_slug, {
                catalogTitle: simulation?.title,
                title: session.simulation_title,
              })}
            </span>
          </span>
        }
        subtitle={
          <span className="font-monoRetro space-y-3">
            <span className="block">
              <span className="hidden lg:inline">
                {session.simulation_slug} {t("· Session")} {session.id.slice(0, 8)} ·{' '}
                {messageCountLabel(session.messages.length, locale)}
              </span>
              <span className="lg:hidden">
                {t("Session")} {session.id.slice(0, 8)} · {messageCountLabel(session.messages.length, locale)}
              </span>
            </span>
            {/* Hidden while a call is live: the call surface owns the
                controls then, and phone-height is better spent on the
                live captions than on a duplicate goals row. */}
            {isOpenConversation && <span className="text-xs">{t("Open conversation · no scoring")}</span>}
            {!inCall && (
              <span className="flex items-end gap-3 max-[400px]:gap-1.5 border-t-2 border-black/10 pt-3 dark:border-retro-ink-dark/20 sm:hidden">
                <VoiceCallButton
                  available={voiceAvailable}
                  isCalling={inCall}
                  starting={startingCall}
                  onStart={handleStartCall}
                />
                {!isOpenConversation && (<Link href={`/sessions/${sessionId}/report`}>
                  <Button variant="outline" size="sm" title={t("View the debrief report for this session")}>
                    {t("Report")}
                  </Button>
                </Link>)}
                <span className="ml-auto flex items-end gap-3 max-[400px]:gap-1.5">
                  {!isOpenConversation && (<GoalProgressSummary
                    align="end"
                    progress={session.goal_progress}
                    goals={simulation?.conversation_goals}
                  />)}
                  {hasTrackedGoals && (
                    <button
                      type="button"
                      className="px-2 py-1 border-2 border-black dark:border-retro-ink-dark bg-white dark:bg-retro-surface-dark text-[10px] font-semibold uppercase tracking-wider2 shadow-retro-2 dark:shadow-retro-dark-2 text-retro-ink dark:text-retro-ink-dark"
                      aria-expanded={goalsExpanded}
                      aria-controls="session-goals"
                      onClick={() => setGoalsExpanded((open) => !open)}
                    >
                      {goalsExpanded ? t("Hide") : t("Show")}
                    </button>
                  )}
                </span>
              </span>
            )}
          </span>
        }
        actions={
          // Right-aligned compact progress bar + voice-call button in the
          // header. Hidden on phone widths so the title/subtitle can use
          // the full card width.
          <div className="hidden sm:flex items-center gap-2">
            {!isOpenConversation && (<Link href={`/sessions/${sessionId}/report`}>
              <Button variant="outline" size="sm" title={t("View the debrief report for this session")}>
                {t("Report")}
              </Button>
            </Link>)}
            <VoiceCallButton
              available={voiceAvailable}
              isCalling={inCall}
              starting={startingCall}
              onStart={handleStartCall}
            />
            {!isOpenConversation && (<GoalProgressSummary
              className="self-center"
              progress={session.goal_progress}
              goals={simulation?.conversation_goals}
            />)}
            {hasTrackedGoals && (
              <button
                type="button"
                className="lg:hidden px-2 py-1 border-2 border-black dark:border-retro-ink-dark bg-white dark:bg-retro-surface-dark text-[10px] font-semibold uppercase tracking-wider2 shadow-retro-2 dark:shadow-retro-dark-2"
                aria-expanded={goalsExpanded}
                aria-controls="session-goals"
                onClick={() => setGoalsExpanded((open) => !open)}
              >
                {goalsExpanded ? t("Hide") : t("Show")}
              </button>
            )}
          </div>
        }
      >
        {!isOpenConversation && <div id="session-goals">
          <GoalProgressChips
            progress={session.goal_progress}
            goals={simulation?.conversation_goals}
          />
        </div>}
      </RetroCard>

      {inCall ? (
        <RetroPanel
          className="flex-1 min-h-0 flex flex-col"
          bodyClassName="flex-1 min-h-0 flex flex-col !p-2 sm:!p-6"
        >
          <VoiceCallSurface
            sessionId={sessionId}
            personaName={simulation?.persona_name}
            onCallEnded={handleCallEnded}
          />
        </RetroPanel>
      ) : (
        <>
          <RetroPanel
            className="flex-1 min-h-0 flex flex-col"
            bodyClassName="flex-1 min-h-0 flex flex-col"
          >
            <ChatTranscript
              messages={session.messages}
              pendingHumans={pendingHumans}
              participants={session?.participants}
              keptBurst={keptBurst}
              burstedAssistant={committedBurst}
              pendingAssistant={streamingAssistant}
              isWaiting={isWaiting}
              persona={
                simulation?.persona_name
                  ? {
                      name: simulation.persona_name,
                      avatarUrl: simulation.avatar_url,
                      slug: simulation.persona_slug,
                      role: simulation.persona_role,
                    }
                  : undefined
              }
            />
          </RetroPanel>

          <RetroCard className="shrink-0" bodyClassName="!p-3 sm:!p-6">
            <QuotaNotice error={quotaError} />
            {session && !localeSettings[siteLocale(session.practice_locale)].voice && (
              <p className="mb-2 text-sm text-secondary-600 dark:text-secondary-400">
                {t("Practice in this language is available in text chat.")}
              </p>
            )}
            <ChatComposer onSend={async (content) => { setQuotaError(null); await handleSend(content); }} />
          </RetroCard>
        </>
      )}

      <RetroDialog
        open={!isOpenConversation && completionDialogOpen}
        onClose={() => setCompletionDialogOpen(false)}
        title={t("Simulation passed successfully")}
      >
        <div className="space-y-5">
          <p className="text-sm text-retro-ink dark:text-retro-ink-dark">
            {t("Every conversation goal for")}{' '}
            <span className="font-semibold">
              {simulationLabel(session.simulation_slug, {
                catalogTitle: simulation?.title,
                title: session.simulation_title,
              })}
            </span>{' '}
            {t("has been achieved. View your debrief report to see how you did, keep practicing in this conversation, or return to the simulations list.")}
          </p>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
            <Button
              variant="outline"
              onClick={() => setCompletionDialogOpen(false)}
            >
              {t("Continue conversation")}
            </Button>
            <Link href="/simulations">
              <Button variant="outline" className="w-full sm:w-auto">
                {t("Back to simulations")}
              </Button>
            </Link>
            {!isOpenConversation && (<Link href={`/sessions/${sessionId}/report`}>
              <Button variant="primary" className="w-full sm:w-auto">
                {t("View report")}
              </Button>
            </Link>)}
          </div>
        </div>
      </RetroDialog>
    </div>
  );
}

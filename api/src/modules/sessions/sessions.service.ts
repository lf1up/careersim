import type { PracticeLocale } from '../../agent/locales.js';
import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';

import { isGroupScene, type AgentParticipant } from '../../agent/types.js';
import type { AgentClient } from '../../agent/client.js';
import type {
  AgentAnalysis,
  AgentConversationResponse,
  AgentDebriefReport,
  AgentGoalProgress,
  AgentMessage,
  AgentWireState,
} from '../../agent/types.js';
import { providerForSlug, type SimulationProvider } from '../../extensions/sdk.js';
import type { AppDatabase } from '../../db/client.js';
import {
  messages,
  sessions,
  type MessageRow,
  type MessageSource,
  type SessionRow,
} from '../../db/schema.js';
import { badRequest, conflict, forbidden, notFound } from '../../plugins/errors.js';
import { isTurnInFlight } from './turn-registry.js';

export interface Range {
  min: number;
  max: number;
}

/**
 * Persona-derived timing hints exposed on session detail so clients can
 * mirror the Gradio dev UI's behaviour (typing delays, inactivity countdown,
 * burst displays). Any field the underlying persona config does not declare
 * is returned as `null`.
 */
/**
 * Tri-state for `startsConversation`:
 * - `true` / `false` — persona always / never opens the session.
 * - `'sometimes'` — persona opens the session with ~50% probability.
 *   The agent resolves the coin flip once at init time; this field still
 *   reflects the raw persona *behaviour* so clients can surface it as
 *   "sometimes opens" in the UI regardless of how this particular session
 *   actually went.
 * - `null` — the persona declared no value (missing / unknown).
 */
export type StartsConversation = boolean | 'sometimes' | null;

export interface SessionConfig {
  starts_conversation: StartsConversation;
  typing_speed_wpm: number | null;
  inactivity_nudge_delay_sec: Range | null;
  max_inactivity_nudges: number | null;
  burstiness: Range | null;
}

export interface SessionDetail {
  practice_locale: PracticeLocale;
  assessment_mode?: 'open' | 'practice';
  evaluation_pending: boolean;
  participants: AgentParticipant[];
  id: string;
  simulation_slug: string;
  /** Title stored on the session snapshot. Null when the snapshot has none. */
  simulation_title: string | null;
  created_at: string;
  updated_at: string;
  messages: Array<{
    id: string;
    role: 'human' | 'ai';
    event_id: string | null;
    actor_id: string | null;
    actor_name: string | null;
    content: string;
    order_index: number;
    /** Origin of the message: text chat vs a voice call. */
    source: MessageSource;
    typing_delay_ms: number | null;
    created_at: string;
  }>;
  goal_progress: AgentGoalProgress[];
  analysis: AgentAnalysis;
  session_config: SessionConfig;
}

export interface SessionSummary {
  practice_locale: PracticeLocale;
  id: string;
  simulation_slug: string;
  /** Title stored on the session snapshot. Null when the snapshot has none. */
  simulation_title: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
  goal_progress: AgentGoalProgress[];
}

export type NudgeSkipReason =
  | 'no_human_activity'
  | 'not_enough_idle'
  | 'budget_exhausted'
  /** Persona did not declare inactivity-nudge config (or set
   *  `inactivityNudges.max` to 0). The server fires zero nudges for this
   *  session — clients can stop polling. */
  | 'nudges_disabled'
  /** Idle + budget OK, but the agent graph returned without appending a new
   *  AI message (e.g. a proactive guard inside the graph short-circuited).
   *  We refund the budget slot so clients can try again later. */
  | 'agent_silent'
  /** A chat turn is currently streaming for this session. Nudging now would
   *  race the turn's version-guarded commits, so the poll skips instead. */
  | 'turn_in_flight';

export type NudgeResult =
  | { nudged: true; session: SessionDetail }
  | { nudged: false; reason: NudgeSkipReason; idle_seconds: number; nudge_count: number };

export interface SessionReportResult {
  session_id: string;
  simulation_slug: string;
  /** Transcript length the report reflects. */
  message_count: number;
  /** True when the cached report was returned without an agent call. */
  cached: boolean;
  report: AgentDebriefReport;
}

interface PersonaPolicy {
  delay: Range;
  maxNudges: number;
}

export interface SessionsService {
  create(userId: string, simulationSlug: string, practiceLocale?: PracticeLocale): Promise<SessionDetail>;
  get(userId: string, sessionId: string): Promise<SessionDetail>;
  list(userId: string): Promise<SessionSummary[]>;
  /**
   * Run one turn for one or more user messages sent before the persona
   * replied. Each item persists as its own bubble; the persona composes a
   * single reply to the whole batch.
   */
  postMessage(userId: string, sessionId: string, contents: string[]): Promise<SessionDetail>;
  /**
   * Batch proactive followup — the AI decides to chime in after its own last
   * message. Not rate-limited; the frontend decides when to ask.
   */
  triggerFollowup(userId: string, sessionId: string): Promise<SessionDetail>;
  /**
   * Persona-driven inactivity nudge. The persona's `inactivityNudgeDelaySec`
   * bounds how long the server waits since the last activity (human reply
   * OR previous nudge), and `inactivityNudges.max` caps the total fires per
   * silence window. Idempotent: clients can poll freely.
   */
  triggerInactivityNudge(userId: string, sessionId: string): Promise<NudgeResult>;
  /**
   * Return the session's debrief report, generating it via the agent when
   * no cached report exists for the current transcript length. Reports are
   * regenerated automatically once the conversation advances (message count
   * mismatch); an unchanged transcript always serves the cached copy.
   */
  getReport(userId: string, sessionId: string): Promise<SessionReportResult>;
  /**
   * Load a session and hand back the snapshot needed to drive an SSE proxy,
   * plus a persist callback for when the stream's final `done` arrives.
   * Used for both turn/stream and proactive/stream.
   */
  prepareStream(
    userId: string,
    sessionId: string,
    /** Origin to stamp on the persisted delta (defaults to text chat). */
    source?: MessageSource,
    /**
     * Optimistic precondition: the snapshot message count the caller based
     * this turn on. Mismatch throws 409 TURN_CONFLICT before any work runs,
     * so a re-run that raced its aborted predecessor's commit surfaces as a
     * retryable conflict instead of silently duplicating messages.
     */
    expectedMessageCount?: number,
  ): Promise<{
    session: SessionRow;
    persist: (finalState: AgentWireState, newMessages: AgentMessage[]) => Promise<SessionDetail>;
  }>;

  /**
   * Internal-caller variant of prepareStream: loads by session id alone,
   * with NO ownership check — the X-Internal-Key shared secret on the
   * route is the entire auth boundary. Used by the agent-voice worker to
   * persist spoken turns without holding the user's bearer token.
   */
  prepareStreamInternal(
    sessionId: string,
    /** Origin to stamp on the persisted delta (defaults to voice). */
    source?: MessageSource,
    expectedMessageCount?: number,
  ): Promise<{
    session: SessionRow;
    persist: (finalState: AgentWireState, newMessages: AgentMessage[]) => Promise<SessionDetail>;
  }>;
}

/**
 * Extract the persona's conversationStyle from a state snapshot. Returns
 * `{}` if the persona (or the style block) is missing, so callers can safely
 * default individual fields.
 */
function readConversationStyle(snapshot: AgentWireState): Record<string, unknown> {
  const persona = (snapshot.persona ?? {}) as Record<string, unknown>;
  const style = persona.conversationStyle;
  return style && typeof style === 'object' ? (style as Record<string, unknown>) : {};
}

function readRange(value: unknown): Range | null {
  if (!value || typeof value !== 'object') return null;
  const obj = value as Record<string, unknown>;
  const min = typeof obj.min === 'number' ? obj.min : null;
  const max = typeof obj.max === 'number' ? obj.max : null;
  if (min === null || max === null) return null;
  return { min, max: Math.max(max, min) };
}

export function extractSessionConfig(snapshot: AgentWireState): SessionConfig {
  const style = isGroupScene(snapshot) ? { startsConversation: false, inactivityNudges: { max: 0 }, burstiness: { min: 0, max: 0 } } : readConversationStyle(snapshot);
  const startsRaw = style.startsConversation;
  // Personas declare `true`, `false`, or `"sometimes"`. Anything else
  // (undefined, nulls, typos) collapses to `null` so clients can treat
  // the field as "unknown" and hide the badge.
  const startsConversation: StartsConversation =
    typeof startsRaw === 'boolean'
      ? startsRaw
      : startsRaw === 'sometimes'
        ? 'sometimes'
        : null;
  const typing = typeof style.typingSpeedWpm === 'number' ? style.typingSpeedWpm : null;
  const nudgeMax =
    style.inactivityNudges &&
    typeof (style.inactivityNudges as Record<string, unknown>).max === 'number'
      ? ((style.inactivityNudges as Record<string, unknown>).max as number)
      : null;

  return {
    starts_conversation: startsConversation,
    typing_speed_wpm: typing,
    inactivity_nudge_delay_sec: readRange(style.inactivityNudgeDelaySec),
    max_inactivity_nudges: nudgeMax,
    burstiness: readRange(style.burstiness),
  };
}

/**
 * Resolve the effective nudge policy for a session directly from the
 * persona's `conversationStyle`. The API trusts whatever the agent
 * declared — if a field is missing we fall back to 0, which effectively
 * disables inactivity nudges for that persona (the budget check returns
 * `nudges_disabled` on the first poll).
 */
export function resolvePersonaPolicy(snapshot: AgentWireState): PersonaPolicy {
  const cfg = extractSessionConfig(snapshot);

  const delayMin = cfg.inactivity_nudge_delay_sec?.min ?? 0;
  const delayMax = Math.max(cfg.inactivity_nudge_delay_sec?.max ?? 0, delayMin);
  const maxNudges = Math.max(0, cfg.max_inactivity_nudges ?? 0);

  return { delay: { min: delayMin, max: delayMax }, maxNudges };
}

/**
 * Deterministic pseudo-random pick inside `[min, max]`. Using a stable seed
 * means every poll within the same silence window returns the same threshold,
 * so idle ramps up monotonically until we fire. The seed rotates on the next
 * human reply (via `lastHumanAt`) and after each fired nudge (via `nudgeIdx`).
 */
export function pickNudgeDelaySec(seed: string, min: number, max: number): number {
  if (max <= min) return min;
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }
  const span = max - min + 1;
  return min + (hash % span);
}

/** Title the agent (or a plugin) stored on the snapshot, if it is a non-empty string. */
export function readSimulationTitle(snapshot: AgentWireState): string | null {
  const title = snapshot.simulation?.title;
  return typeof title === 'string' && title.trim().length > 0 ? title : null;
}

export function createSessionsService(
  db: AppDatabase,
  agent: AgentClient,
  providers: readonly SimulationProvider[] = [],
): SessionsService {
  async function loadSessionOrThrow(userId: string, sessionId: string): Promise<SessionRow> {
    const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!row) throw notFound('Session not found');
    if (row.userId !== userId) throw forbidden('You do not own this session');
    return row;
  }

  /**
   * Load by id with NO ownership check. Only for routes guarded by the
   * X-Internal-Key shared secret (the agent-voice worker) — user-facing
   * handlers must keep going through loadSessionOrThrow.
   */
  async function loadSessionInternal(sessionId: string): Promise<SessionRow> {
    const [row] = await db.select().from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!row) throw notFound('Session not found');
    return row;
  }

  async function buildDetail(session: SessionRow): Promise<SessionDetail> {
    const rows = await db
      .select()
      .from(messages)
      .where(eq(messages.sessionId, session.id))
      .orderBy(asc(messages.orderIndex));
    const snapshot = session.stateSnapshot;
    return {
      id: session.id,
      practice_locale: snapshot.practice_locale ?? 'en',
      simulation_slug: session.simulationSlug,
      simulation_title: readSimulationTitle(snapshot),
      created_at: session.createdAt.toISOString(),
      updated_at: session.updatedAt.toISOString(),
      ...(snapshot.simulation?.evaluationMode === 'open' || snapshot.simulation?.evaluationMode === 'practice' ? {assessment_mode: snapshot.simulation.evaluationMode} : {}),
      evaluation_pending: snapshot.simulation?.evaluationMode !== 'open' && isGroupScene(snapshot) && snapshot.needs_evaluation === true,
      participants: Object.entries(snapshot.characters ?? {}).map(([actor_id, character]) => ({
        actor_id, name: String(character.persona.name ?? actor_id),
        persona_slug: String(character.persona.slug ?? ""), role: String(character.persona.role ?? ""),
      })),
      messages: rows.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        event_id: m.eventId,
        actor_id: m.actorId,
        actor_name: m.actorName,
        order_index: m.orderIndex,
        source: m.source,
        typing_delay_ms: m.typingDelayMs,
        created_at: m.createdAt.toISOString(),
      })),
      goal_progress: snapshot.simulation?.evaluationMode === 'open' ? [] : snapshot.goal_progress ?? [],
      analysis: {
        user_sentiment: snapshot.last_user_sentiment ?? null,
        user_emotion: snapshot.last_user_emotion ?? null,
        ai_sentiment: snapshot.last_ai_sentiment ?? null,
        ai_emotion: snapshot.last_ai_emotion ?? null,
      },
      session_config: extractSessionConfig(snapshot),
    };
  }

  async function persistMessageDelta(
    executor: AppDatabase,
    sessionId: string,
    existingCount: number,
    agentMessages: AgentMessage[],
    source: MessageSource = 'text',
  ): Promise<void> {
    if (agentMessages.length < existingCount) {
      // The agent's final state has FEWER messages than the table — this
      // turn ran against a stale snapshot while another turn committed.
      // With the session version guard this should be unreachable; fail
      // loudly rather than silently dropping the turn's messages.
      throw conflict(
        'Session was modified by a concurrent turn',
        'TURN_CONFLICT',
      );
    }
    if (agentMessages.length === existingCount) return;
    const delta = agentMessages.slice(existingCount);
    const values = delta.map((m, i) => ({
      sessionId,
      role: m.role,
      content: m.content,
      eventId: m.event_id,
      actorId: m.actor_id,
      actorName: m.actor_name,
      orderIndex: existingCount + i,
      source,
      typingDelayMs: null as number | null,
    }));
    await executor.insert(messages).values(values);
  }

  interface UpdatePatch {
    stateSnapshot?: AgentWireState;
    lastHumanMessageAt?: Date | null;
    lastNudgeAt?: Date | null;
    nudgeCountSinceHuman?: number;
  }

  /**
   * Persist a session patch with an optimistic-concurrency check. The
   * caller passes the `version` it loaded the session at; if another turn
   * committed in the meantime the row no longer matches and we throw a
   * 409 so the caller retries against fresh state instead of silently
   * overwriting the other turn (lost update).
   */
  async function updateSession(
    executor: AppDatabase,
    sessionId: string,
    expectedVersion: number,
    patch: UpdatePatch,
  ): Promise<SessionRow> {
    const [updated] = await executor
      .update(sessions)
      .set({
        ...patch,
        version: sql`${sessions.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(sessions.id, sessionId), eq(sessions.version, expectedVersion)))
      .returning();
    if (!updated) {
      const [row] = await executor
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .limit(1);
      if (!row) throw notFound('Session not found');
      throw conflict(
        'Session was modified by a concurrent turn',
        'TURN_CONFLICT',
      );
    }
    return updated;
  }

  async function countMessages(executor: AppDatabase, sessionId: string): Promise<number> {
    const [row] = await executor
      .select({ c: sql<number>`count(*)::int` })
      .from(messages)
      .where(eq(messages.sessionId, sessionId));
    return row?.c ?? 0;
  }

  async function applyResponse(
    session: SessionRow,
    response: AgentConversationResponse,
    patch: UpdatePatch = {},
    source: MessageSource = 'text',
  ): Promise<SessionDetail> {
    // Run the version claim and the transcript insert in one transaction:
    // either both commit or both roll back, so a failed message insert can
    // never leave the session pointing at a snapshot the transcript hasn't
    // caught up to (and vice versa).
    const updated = await db.transaction(async (tx) => {
      // Claim the version FIRST: if a concurrent turn committed since
      // `session` was loaded this throws 409 before any message rows are
      // written, so a conflicting turn can never leave partial data.
      const updatedRow = await updateSession(tx, session.id, session.version, {
        stateSnapshot: session.stateSnapshot.practice_locale
          ? { ...response.state, practice_locale: session.stateSnapshot.practice_locale }
          : response.state,
        ...patch,
      });
      const existing = await countMessages(tx, session.id);
      await persistMessageDelta(tx, session.id, existing, response.state.messages ?? [], source);
      return updatedRow;
    });
    return buildDetail(updated);
  }

  /** Build the post-human patch: clocks reset, nudge budget reset. */
  function humanTurnPatch(now: Date): UpdatePatch {
    return {
      lastHumanMessageAt: now,
      lastNudgeAt: null,
      nudgeCountSinceHuman: 0,
    };
  }

  return {
    async create(userId, simulationSlug, practiceLocale) {
      const provider = simulationSlug.includes(':')
        ? providerForSlug(providers, simulationSlug)
        : null;
      if (simulationSlug.includes(':') && !provider) {
        throw notFound(`Simulation "${simulationSlug}" was not found`);
      }

      let response: AgentConversationResponse;
      if (provider) {
        const prepared = await provider.prepareSession({ slug: simulationSlug, userId, ...(practiceLocale && { practiceLocale }) });
        const state = { ...prepared.state, ...(practiceLocale && { practice_locale: practiceLocale }) };
        if (prepared.state.proactive_trigger === 'start') {
          response = await agent.proactive({ state, triggerType: 'start' });
        } else {
          response = {
            state,
            messages: state.messages ?? [],
            goal_progress: state.goal_progress ?? [],
            analysis: {},
          };
        }
      } else {
        response = await agent.initConversation({ simulationSlug, ...(practiceLocale && { practiceLocale }) });
      }

      const row = await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(sessions)
          .values({ userId, simulationSlug, stateSnapshot: { ...response.state, ...(practiceLocale && { practice_locale: practiceLocale }) } })
          .returning();
        if (!created) throw new Error('Failed to create session');

        const agentMessages = response.state.messages ?? [];
        if (agentMessages.length > 0) {
          await persistMessageDelta(tx, created.id, 0, agentMessages);
        }
        await provider?.onSessionCreated?.({
          slug: simulationSlug,
          userId,
          sessionId: created.id,
          db: tx,
        });
        return created;
      });
      return buildDetail(row);
    },

    async get(userId, sessionId) {
      const session = await loadSessionOrThrow(userId, sessionId);
      return buildDetail(session);
    },

    async list(userId) {
      const sessionRows = await db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, userId))
        .orderBy(desc(sessions.createdAt));
      if (sessionRows.length === 0) return [];

      const counts = await db
        .select({
          sessionId: messages.sessionId,
          count: sql<number>`count(*)::int`,
        })
        .from(messages)
        .groupBy(messages.sessionId);

      const byId = new Map(counts.map((c) => [c.sessionId, Number(c.count)]));
      return sessionRows.map((r) => ({
        id: r.id,
        practice_locale: r.stateSnapshot.practice_locale ?? 'en',
        simulation_slug: r.simulationSlug,
        simulation_title: readSimulationTitle(r.stateSnapshot),
        created_at: r.createdAt.toISOString(),
        updated_at: r.updatedAt.toISOString(),
        message_count: byId.get(r.id) ?? 0,
        goal_progress: r.stateSnapshot.goal_progress ?? [],
      }));
    },

    async postMessage(userId, sessionId, contents) {
      const session = await loadSessionOrThrow(userId, sessionId);
      const response = await agent.turn({
        state: session.stateSnapshot,
        userMessages: contents,
      });
      return applyResponse(session, response, humanTurnPatch(new Date()));
    },

    async triggerFollowup(userId, sessionId) {
      const session = await loadSessionOrThrow(userId, sessionId);
      if (isGroupScene(session.stateSnapshot)) throw badRequest("Group scenes advance when you send a message", "GROUP_FOLLOWUP_DISABLED");
      const response = await agent.proactive({
        state: session.stateSnapshot,
        triggerType: 'followup',
      });
      // Followups do NOT reset the inactivity clock or the nudge budget — the
      // session is still waiting for the human.
      return applyResponse(session, response);
    },

    async triggerInactivityNudge(userId, sessionId) {
      const session = await loadSessionOrThrow(userId, sessionId);
      const now = new Date();

      // A streaming chat turn owns the session right now: the nudge's
      // idempotency check is evaluated at POST time, but the turn only
      // resets `lastHumanMessageAt` when its first messages persist — so
      // without this guard a nudge dispatched mid-turn would collide with
      // the turn's commits on the version guard. Skip; the next poll
      // retries once the turn has settled.
      if (isTurnInFlight(sessionId)) {
        const baselineMs = (session.lastHumanMessageAt ?? session.createdAt).getTime();
        return {
          nudged: false,
          reason: 'turn_in_flight',
          idle_seconds: Math.floor((now.getTime() - baselineMs) / 1000),
          nudge_count: session.nudgeCountSinceHuman,
        };
      }

      // Policy is derived purely from the persona's conversationStyle — the
      // API trusts whatever the agent declared (mirroring the Gradio dev UI).
      const persona = resolvePersonaPolicy(session.stateSnapshot);

      // Persona explicitly opted out of inactivity nudges (or never declared
      // the config at all). Short-circuit before touching the idle math so
      // the caller gets a crisp signal instead of a misleading
      // `budget_exhausted` on every poll.
      if (persona.maxNudges <= 0) {
        const baselineMs = (session.lastHumanMessageAt ?? session.createdAt).getTime();
        return {
          nudged: false,
          reason: 'nudges_disabled',
          idle_seconds: Math.floor((now.getTime() - baselineMs) / 1000),
          nudge_count: session.nudgeCountSinceHuman,
        };
      }

      // The countdown to the *next* nudge resets every time anything in the
      // conversation happens — a human reply OR a fired nudge. Without this,
      // once the first nudge fires at e.g. 72s, the 77s / 82s ticks still
      // see 77 / 82 seconds of idle, so every subsequent tick past the
      // window would fire too, chaining the persona's `max_nudges` back to
      // back with no gap. Gradio's `Timer` reaches the same effect by
      // resetting its local clock after sending a proactive message.
      const hasHuman = session.lastHumanMessageAt !== null;
      const baselineMs = Math.max(
        (session.lastHumanMessageAt ?? session.createdAt).getTime(),
        session.lastNudgeAt?.getTime() ?? 0,
      );
      const idleSeconds = Math.floor((now.getTime() - baselineMs) / 1000);

      // Stable delay threshold for this idle sub-window. The seed rotates on
      // every human reply (new `lastHumanAt`), after every fired nudge (via
      // the new `baselineMs`), and when the count increments — so each
      // sub-window gets its own pseudo-random pick inside [min, max].
      const seed = `${session.id}:${baselineMs}:${session.nudgeCountSinceHuman}`;
      const pickedDelay = pickNudgeDelaySec(seed, persona.delay.min, persona.delay.max);

      if (idleSeconds < pickedDelay) {
        return {
          nudged: false,
          reason: hasHuman ? 'not_enough_idle' : 'no_human_activity',
          idle_seconds: idleSeconds,
          nudge_count: session.nudgeCountSinceHuman,
        };
      }

      if (session.nudgeCountSinceHuman >= persona.maxNudges) {
        return {
          nudged: false,
          reason: 'budget_exhausted',
          idle_seconds: idleSeconds,
          nudge_count: session.nudgeCountSinceHuman,
        };
      }

      const priorMessageCount = await countMessages(db, session.id);
      const response = await agent.proactive({
        state: session.stateSnapshot,
        triggerType: 'inactivity',
      });
      const agentMessages = response.state.messages ?? [];

      // If the graph returned without appending anything, we don't want to
      // burn a slot in the persona's nudge budget — otherwise clients see
      // "nudged: true" with zero new content and then `budget_exhausted`
      // on the next call, which is confusing and wasteful.
      if (agentMessages.length <= priorMessageCount) {
        return {
          nudged: false,
          reason: 'agent_silent',
          idle_seconds: idleSeconds,
          nudge_count: session.nudgeCountSinceHuman,
        };
      }

      const detail = await applyResponse(session, response, {
        lastNudgeAt: now,
        nudgeCountSinceHuman: session.nudgeCountSinceHuman + 1,
      });
      return { nudged: true, session: detail };
    },

    async getReport(userId, sessionId) {
      const session = await loadSessionOrThrow(userId, sessionId);
      const snapshot = session.stateSnapshot;
      if (snapshot.simulation?.evaluationMode === 'open') throw badRequest('Open conversations have no scored report.', 'OPEN_CONVERSATION');
      const transcript = snapshot.messages ?? [];
      const currentCount = transcript.length;

      if (!transcript.some((m) => m.role === 'human')) {
        throw badRequest(
          'Send at least one message before requesting a report',
          'NO_USER_MESSAGES',
        );
      }

      if (session.report && session.reportMessageCount === currentCount) {
        return {
          session_id: session.id,
          simulation_slug: session.simulationSlug,
          message_count: currentCount,
          cached: true,
          report: session.report,
        };
      }

      const { report } = await agent.debrief({ state: snapshot });

      // The agent has no message timestamps, so wall-clock duration is
      // computed here from the persisted transcript rows.
      // Restrict to the snapshot used for message_count so a concurrent turn
      // cannot stretch duration past the transcript the report was built on.
      const [bounds] = await db
        .select({
          first: sql<string | null>`min(${messages.createdAt})`,
          last: sql<string | null>`max(${messages.createdAt})`,
        })
        .from(messages)
        .where(
          and(eq(messages.sessionId, session.id), lt(messages.orderIndex, currentCount)),
        );
      let durationSeconds: number | null = null;
      if (bounds?.first && bounds.last) {
        durationSeconds = Math.max(
          0,
          Math.round(
            (new Date(bounds.last).getTime() - new Date(bounds.first).getTime()) / 1000,
          ),
        );
      }
      report.stats = { ...report.stats, duration_seconds: durationSeconds };

      // Plain (non-version-guarded) update: the report never touches
      // `state_snapshot`, so this write must not 409 a concurrent turn —
      // and `updatedAt` stays untouched so report generation doesn't
      // reorder the "recent sessions" list. If a turn commits between our
      // load and this persist, the stored `reportMessageCount` simply
      // won't match anymore and the next GET regenerates.
      await db
        .update(sessions)
        .set({ report, reportMessageCount: currentCount })
        .where(eq(sessions.id, session.id));

      return {
        session_id: session.id,
        simulation_slug: session.simulationSlug,
        message_count: currentCount,
        cached: false,
        report,
      };
    },

    async prepareStream(userId, sessionId, source = 'text', expectedMessageCount) {
      const session = await loadSessionOrThrow(userId, sessionId);
      return buildStreamContext(session, source, expectedMessageCount);
    },

    async prepareStreamInternal(sessionId, source = 'voice', expectedMessageCount) {
      const session = await loadSessionInternal(sessionId);
      return buildStreamContext(session, source, expectedMessageCount);
    },
  };

  /**
   * Shared core of prepareStream / prepareStreamInternal: the optimistic
   * TURN_CONFLICT precondition plus the persist callback that commits the
   * streamed delta once the agent emits `done`.
   */
  function buildStreamContext(
    session: SessionRow,
    source: MessageSource,
    expectedMessageCount?: number,
  ) {
    if (source === "voice" && isGroupScene(session.stateSnapshot)) throw badRequest("Group scenes currently support text chat only", "GROUP_VOICE_UNSUPPORTED");
    if (expectedMessageCount !== undefined) {
      const actual = (session.stateSnapshot.messages ?? []).length;
      if (actual !== expectedMessageCount) {
        throw conflict(
          'Session transcript changed since the caller last read it',
          'TURN_CONFLICT',
        );
      }
    }
    // The persist callback may run several times per turn — once per
    // streamed AI message on the public route (incremental persistence),
    // then once more at `done`. Each call claims the next row version, so
    // chain the expectation across calls instead of reusing the version
    // the session was loaded at.
    let nextExpectedVersion = session.version;

    return {
      session,
      persist: async (finalState: AgentWireState, newMessages: AgentMessage[]) => {
        const response: AgentConversationResponse = {
          state: finalState,
          messages: newMessages,
          goal_progress: finalState.goal_progress ?? [],
          analysis: {
            user_sentiment: finalState.last_user_sentiment ?? null,
            user_emotion: finalState.last_user_emotion ?? null,
            ai_sentiment: finalState.last_ai_sentiment ?? null,
            ai_emotion: finalState.last_ai_emotion ?? null,
          },
        };
        // The streaming caller decides whether human-turn counters should
        // reset. Today turn/stream always follows a user message, and
        // proactive/stream never does. We detect the former by checking if
        // the incoming delta starts with a HumanMessage.
        const existingCount = await countMessages(db, session.id);
        const delta = (finalState.messages ?? []).slice(existingCount);
        const isHumanTurn = delta.some((m) => m.role === 'human');
        const patch: UpdatePatch = isHumanTurn ? humanTurnPatch(new Date()) : {};
        const detail = await applyResponse(
          { ...session, version: nextExpectedVersion },
          response,
          patch,
          source,
        );
        nextExpectedVersion += 1;
        return detail;
      },
    };
  }
}

export type { MessageRow };

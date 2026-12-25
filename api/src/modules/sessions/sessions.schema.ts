import { z } from 'zod';
import { practiceLocaleSchema } from '../../agent/locales.js';

export const createSessionSchema = z.object({
  practice_locale: practiceLocaleSchema.optional(),
  simulation_slug: z.string().min(1).max(200),
});

const messageContentSchema = z.string().min(1).max(8000);

export const sendMessageSchema = z.object({
  /**
   * One user message, or a batch of them. A batch happens when the user
   * sent several messages before the persona replied (rapid chat sends,
   * voice utterances split by pauses): each item is persisted as its own
   * bubble and the persona composes a single reply to the whole batch.
   */
  content: z.union([
    messageContentSchema,
    z.array(messageContentSchema).min(1).max(10),
  ]),
  /**
   * Origin of the turn. Web text chat omits this (defaults to `text`); the
   * voice worker sets `voice` so the persisted turn is tagged as spoken.
   */
  source: z.enum(['text', 'voice']).optional(),
  /**
   * Optimistic precondition: the transcript length the caller based this
   * turn on. When set and the session's snapshot has a different message
   * count, the request fails with 409 TURN_CONFLICT instead of running.
   * The voice worker sends it when re-running an abandoned turn — an
   * abort can race the aborted stream's own commit, and this turns the
   * would-be silent duplication into a retryable conflict.
   */
  expected_message_count: z.number().int().nonnegative().optional(),
});

/**
 * Followup proactive triggers only — `inactivity` goes through
 * `POST /sessions/:id/nudge` and `start` is handled at session init.
 */
export const followupProactiveSchema = z.object({
  trigger_type: z.literal('followup'),
});

export const nudgeSkippedResponseSchema = z.object({
  nudged: z.literal(false),
  /**
   * - no_human_activity: session has never seen a human message yet and the
   *   persona-picked opening delay hasn't elapsed.
   * - not_enough_idle:   the persona's `inactivityNudgeDelaySec` window
   *   hasn't elapsed since the last activity (human reply OR previous nudge).
   * - budget_exhausted:  `persona.inactivityNudges.max` already fired in
   *   this silence window.
   * - nudges_disabled:   the persona did not declare inactivity-nudge config
   *   (or set `inactivityNudges.max` to 0). Clients can stop polling.
   * - agent_silent:      idle + budget both OK, but the agent graph returned
   *   without appending an AI message. Budget slot is refunded.
   * - turn_in_flight:    a chat turn is currently streaming for this session;
   *   nudging now would race the turn's commits, so skip and retry later.
   */
  reason: z.enum([
    'no_human_activity',
    'not_enough_idle',
    'budget_exhausted',
    'nudges_disabled',
    'agent_silent',
    'turn_in_flight',
  ]),
  idle_seconds: z.number().int(),
  nudge_count: z.number().int(),
});

export const messageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['human', 'ai']),
  event_id: z.string().nullable().optional(),
  actor_id: z.string().nullable().optional(),
  actor_name: z.string().nullable().optional(),
  content: z.string(),
  order_index: z.number().int(),
  source: z.enum(['text', 'voice']),
  typing_delay_ms: z.number().int().nullable(),
  created_at: z.string(),
});

export const goalProgressSchema = z.record(z.string(), z.unknown());

export const sessionSummarySchema = z.object({
  practice_locale: practiceLocaleSchema,
  id: z.uuid(),
  simulation_slug: z.string(),
  simulation_title: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  message_count: z.number().int(),
  goal_progress: z.array(goalProgressSchema),
});

/**
 * Sentiment / emotion fields from the agent's evaluator are intentionally
 * opaque here: historically they were short strings, but the current
 * evaluation node in `agent/src/careersim_agent/graph/nodes/evaluation.py`
 * returns structured objects like `{ label, confidence, source }`. We keep
 * the known keys documented but accept any JSON value so the API never
 * blocks on a richer evaluator payload.
 */
const analysisValueSchema = z.unknown();

export const analysisSchema = z
  .object({
    user_sentiment: analysisValueSchema.optional(),
    user_emotion: analysisValueSchema.optional(),
    ai_sentiment: analysisValueSchema.optional(),
    ai_emotion: analysisValueSchema.optional(),
  })
  .loose();

/**
 * Persona-derived timing hints surfaced so clients can mirror the Gradio
 * dev UI's behaviour — pick a random inactivity delay in range, stop after
 * `max_inactivity_nudges`, and render typing indicators at the persona's
 * pace. Any missing field is returned as `null` when the underlying persona
 * config does not declare it.
 */
const rangeSchema = z.object({
  min: z.number().nonnegative(),
  max: z.number().nonnegative(),
});

export const sessionConfigSchema = z.object({
  // `true`/`false` — persona always/never opens. `"sometimes"` — persona
  // opens with ~50% probability (agent decides at init, but this field
  // still reports the raw behaviour so the UI can label it). `null` —
  // persona did not declare a value.
  starts_conversation: z
    .union([z.boolean(), z.literal('sometimes')])
    .nullable(),
  typing_speed_wpm: z.number().int().nonnegative().nullable(),
  inactivity_nudge_delay_sec: rangeSchema.nullable(),
  max_inactivity_nudges: z.number().int().nonnegative().nullable(),
  burstiness: rangeSchema.nullable(),
});

export const sessionDetailSchema = z.object({
  practice_locale: practiceLocaleSchema,
  assessment_mode: z.enum(['open','practice']).optional(),
  evaluation_pending: z.boolean(),
  id: z.uuid(),
  simulation_slug: z.string(),
  simulation_title: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  participants: z.array(z.object({
    actor_id: z.string(), name: z.string(), persona_slug: z.string(), role: z.string(),
  })),
  messages: z.array(messageSchema),
  goal_progress: z.array(goalProgressSchema),
  analysis: analysisSchema,
  session_config: sessionConfigSchema,
});

export const sessionListResponseSchema = z.object({
  sessions: z.array(sessionSummarySchema),
});

// ---------------------------------------------------------------------------
// Post-session debrief report. Known fields are typed for OpenAPI clients;
// the envelope stays `.loose()` so the agent can enrich the report without
// the API silently stripping new fields on serialization.
// ---------------------------------------------------------------------------

export const debriefSkillSchema = z
  .object({
    key: z.string(),
    score: z.number(),
    rationale: z.string(),
  })
  .loose();

export const debriefTonePhaseSchema = z
  .object({
    phase: z.string(),
    tone: z.string(),
    note: z.string(),
  })
  .loose();

export const debriefKeyMomentSchema = z
  .object({
    message_index: z.number().int(),
    role: z.string(),
    label: z.string(),
    note: z.string(),
  })
  .loose();

export const debriefReportSchema = z
  .object({
    version: z.number().int(),
    generated_at: z.string(),
    overall_score: z.number(),
    skills: z.array(debriefSkillSchema),
    goal_outcome: z
      .object({
        score: z.number(),
        total: z.number().int(),
        required: z.number().int(),
        achieved_required: z.number().int(),
        achieved_total: z.number().int(),
      })
      .loose()
      .nullable(),
    stats: z.record(z.string(), z.unknown()),
    emotional_tone: z
      .object({
        overall: z.string(),
        journey: z.array(debriefTonePhaseSchema),
      })
      .loose(),
    summary: z.string(),
    strengths: z.array(z.string()),
    improvement_areas: z.array(z.string()),
    advice: z.array(z.string()),
    key_moments: z.array(debriefKeyMomentSchema),
    voice: z.record(z.string(), z.unknown()).nullable(),
  })
  .loose();

export const sessionReportResponseSchema = z.object({
  session_id: z.uuid(),
  simulation_slug: z.string(),
  message_count: z.number().int(),
  cached: z.boolean(),
  report: debriefReportSchema,
});

export const nudgeFiredResponseSchema = z.object({
  nudged: z.literal(true),
  session: sessionDetailSchema,
});

export const nudgeResponseSchema = z.union([
  nudgeFiredResponseSchema,
  nudgeSkippedResponseSchema,
]);

export type CreateSessionInput = z.infer<typeof createSessionSchema>;
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

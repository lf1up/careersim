import { isGroupScene } from '../../agent/types.js';
import { badRequest } from '../../plugins/errors.js';
import { timingSafeEqual } from 'node:crypto';

import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import type { AgentClient } from '../../agent/client.js';
import type {
  AgentMessage,
  AgentStreamMessageEvent,
  AgentWireState,
  ProactiveTrigger,
} from '../../agent/types.js';
import type { AppDatabase } from '../../db/client.js';
import type { SimulationProvider } from '../../extensions/sdk.js';
import { HttpError } from '../../plugins/errors.js';
import { rateLimitPolicy } from '../../plugins/rate-limit.js';
import { isCorsOriginAllowed } from '../../utils/cors.js';
import { createSessionsService } from './sessions.service.js';
import {
  clearInFlightTurn,
  supersedeInFlightTurn,
} from './turn-registry.js';
import {
  createSessionSchema,
  followupProactiveSchema,
  nudgeResponseSchema,
  sendMessageSchema,
  sessionDetailSchema,
  sessionListResponseSchema,
  sessionReportResponseSchema,
} from './sessions.schema.js';

interface SessionsRouteOptions {
  db: AppDatabase;
  agent: AgentClient;
  simulationProviders?: readonly SimulationProvider[];
  corsAllowedOrigins?: string[];
  /** Empty-allowlist policy for the SSE proxy's manual CORS echo. */
  corsAllowAllWhenEmpty?: boolean;
  /**
   * Shared secret the agent-voice worker sends as `X-Internal-Key` on
   * `/internal/sessions/:id/messages/stream` (same `AGENT_INTERNAL_KEY`
   * the other internal voice routes use). When empty the internal route
   * 503s rather than silently allowing all callers.
   */
  internalKey?: string;
}

export const sessionsRoutes: FastifyPluginAsyncZod<SessionsRouteOptions> = async (app, opts) => {
  const service = createSessionsService(opts.db, opts.agent, opts.simulationProviders ?? []);
  const corsAllowedOrigins = opts.corsAllowedOrigins ?? [];
  const corsAllowAllWhenEmpty = opts.corsAllowAllWhenEmpty ?? false;

  app.post(
    '/sessions',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.createSession() },
      preHandler: app.checkSessionQuota,
      schema: {
        tags: ['sessions'],
        summary: 'Create a new conversation session',
        security: [{ bearerAuth: [] }],
        body: createSessionSchema,
        response: { 201: sessionDetailSchema },
      },
    },
    async (request, reply) => {
      const detail = await service.create(request.user.sub, request.body.simulation_slug, request.body.practice_locale);
      reply.code(201);
      return detail;
    },
  );

  app.get(
    '/sessions',
    {
      onRequest: [app.authenticate],
      schema: {
        tags: ['sessions'],
        summary: "List caller's sessions",
        security: [{ bearerAuth: [] }],
        response: { 200: sessionListResponseSchema },
      },
    },
    async (request) => {
      const rows = await service.list(request.user.sub);
      return { sessions: rows };
    },
  );

  app.get(
    '/sessions/:id',
    {
      onRequest: [app.authenticate],
      schema: {
        tags: ['sessions'],
        summary: 'Get session detail (persisted messages + latest agent analysis)',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
        response: { 200: sessionDetailSchema },
      },
    },
    async (request) => {
      return service.get(request.user.sub, request.params.id);
    },
  );

  app.get(
    '/sessions/:id/report',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.sessionReport() },
      schema: {
        tags: ['sessions'],
        summary: 'Get (or generate) the session debrief report',
        description:
          'Returns the cached debrief report when the transcript has not changed since it was generated; otherwise asks the agent to generate a fresh one (an LLM call — expect a few seconds) and caches it. Fails with 400 NO_USER_MESSAGES when the user has not sent anything yet.',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
        response: { 200: sessionReportResponseSchema },
      },
    },
    async (request) => {
      return service.getReport(request.user.sub, request.params.id);
    },
  );

  app.post(
    '/sessions/:id/messages',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.sendMessage() },
      preHandler: app.checkTextMessageQuota,
      schema: {
        tags: ['sessions'],
        summary: 'Send a user message (batch, returns full updated session)',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
        body: sendMessageSchema,
        response: { 200: sessionDetailSchema },
      },
    },
    async (request) => {
      const contents = Array.isArray(request.body.content)
        ? request.body.content
        : [request.body.content];
      return service.postMessage(request.user.sub, request.params.id, contents);
    },
  );

  // ---------------------------------------------------------------------------
  // Proactive followup — batch + SSE.
  //
  // Only `followup` is accepted here. `start` runs once during /sessions
  // creation; `inactivity` goes through /sessions/:id/nudge (guardrailed).
  // ---------------------------------------------------------------------------

  app.post(
    '/sessions/:id/proactive',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.proactive() },
      schema: {
        tags: ['sessions'],
        summary: 'Trigger a batch followup message from the agent',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
        body: followupProactiveSchema,
        response: { 200: sessionDetailSchema },
      },
    },
    async (request) => {
      return service.triggerFollowup(request.user.sub, request.params.id);
    },
  );

  app.post(
    '/sessions/:id/proactive/stream',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.proactive() },
      schema: {
        tags: ['sessions'],
        summary: 'Trigger a followup message and stream it back as SSE',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
        body: followupProactiveSchema,
      },
    },
    async (request, reply) => {
      const trigger: ProactiveTrigger = 'followup';
      await runSseProxy(app, request, reply, {
        kind: 'proactive',
        sessionId: request.params.id,
        persistence: 'done-only',
        corsAllowedOrigins,
        corsAllowAllWhenEmpty,
        load: () => service.prepareStream(request.user.sub, request.params.id),
        agent: (state, signal) =>
          opts.agent.streamProactive({ state, triggerType: trigger, signal }),
      });
    },
  );

  // ---------------------------------------------------------------------------
  // Inactivity nudge — batch only, guardrailed.
  // ---------------------------------------------------------------------------

  app.post(
    '/sessions/:id/nudge',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.nudge() },
      schema: {
        tags: ['sessions'],
        summary: 'Attempt an inactivity nudge (batch, persona-driven)',
        description:
          'Idempotent: the server decides whether to dispatch to the agent based on the persona\'s `conversationStyle.inactivityNudgeDelaySec` and `inactivityNudges`. Returns `{ nudged: false, reason }` if skipped.',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
        response: { 200: nudgeResponseSchema },
      },
    },
    async (request) => service.triggerInactivityNudge(request.user.sub, request.params.id),
  );

  // ---------------------------------------------------------------------------
  // Turn + SSE message proxy.
  // ---------------------------------------------------------------------------

  app.post(
    '/sessions/:id/messages/stream',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.sendMessage() },
      preHandler: app.checkTextMessageQuota,
      schema: {
        tags: ['sessions'],
        summary: 'Send a user message and stream AI responses (SSE)',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
        body: sendMessageSchema,
      },
    },
    async (request, reply) => {
      const userMessages = Array.isArray(request.body.content)
        ? request.body.content
        : [request.body.content];
      const source = request.body.source ?? 'text';
      const expectedMessageCount = request.body.expected_message_count;
      await runSseProxy(app, request, reply, {
        kind: 'turn',
        sessionId: request.params.id,
        persistence: 'incremental',
        corsAllowedOrigins,
        corsAllowAllWhenEmpty,
        load: () =>
          service.prepareStream(
            request.user.sub,
            request.params.id,
            source,
            expectedMessageCount,
          ),
        agent: (state, signal) =>
          opts.agent.streamTurn({ state, userMessages, signal }),
      });
    },
  );

  // ---------------------------------------------------------------------------
  // Internal voice-turn route. The agent-voice worker persists spoken turns
  // here under the X-Internal-Key shared secret instead of the user's bearer
  // token, so user JWTs never ride LiveKit participant metadata (visible to
  // every room participant). No ownership check or per-user rate limit: the
  // shared secret is the trust boundary, and voice abuse is bounded by the
  // /voice/start quota gate plus the worker-reported call-duration debit.
  // ---------------------------------------------------------------------------

  app.post(
    '/internal/sessions/:id/messages/stream',
    {
      config: { rateLimit: rateLimitPolicy.voiceInternal() },
      schema: {
        tags: ['internal'],
        summary: 'Internal: persist a voice turn and stream the persona reply (SSE)',
        params: z.object({ id: z.uuid() }),
        body: sendMessageSchema,
        hide: true,
      },
    },
    async (request, reply) => {
      assertInternalKey(request.headers['x-internal-key']);
      const userMessages = Array.isArray(request.body.content)
        ? request.body.content
        : [request.body.content];
      const source = request.body.source ?? 'voice';
      const expectedMessageCount = request.body.expected_message_count;
      await runSseProxy(app, request, reply, {
        kind: 'turn',
        sessionId: request.params.id,
        internal: true,
        // A spoken reply must survive interruptions, just like text chat.
        persistence: 'incremental',
        corsAllowedOrigins,
        corsAllowAllWhenEmpty,
        load: () =>
          service.prepareStreamInternal(
            request.params.id,
            source,
            expectedMessageCount,
          ),
        agent: (state, signal) =>
          opts.agent.streamTurn({ state, userMessages, signal }),
      });
    },
  );

  // Shared guard for the internal worker<->API turn route. Timing-safe
  // comparison; fails closed (503) when the key is unset so a misconfigured
  // deploy never accepts unauthenticated internal calls.
  function assertInternalKey(provided: unknown): void {
    const expected = opts.internalKey ?? '';
    if (!expected) {
      throw new HttpError(
        503,
        'Internal session routes are disabled (AGENT_INTERNAL_KEY unset)',
        'internal_disabled',
      );
    }
    const providedBuf = Buffer.from(typeof provided === 'string' ? provided : '', 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
      throw new HttpError(401, 'Internal key required', 'unauthorized');
    }
  }
};

// ---------------------------------------------------------------------------
// Shared SSE proxy helper. Forwards every agent `message` event (minus the
// heavy per-event state snapshot, which clients never read) and persists
// according to `persistence`:
//
//  - 'incremental' (text and voice turns): every message event is persisted
//    BEFORE it is forwarded, so anything the client renders is already
//    durable — abandoning the stream mid-turn (the web client's interrupt)
//    never loses messages the user has seen.
//  - 'done-only' (proactive): persists the delta once on the final
//    `done` event and drops the turn when the client disconnects first.
// ---------------------------------------------------------------------------

interface SseProxyContext {
  internal?: boolean;
  kind: 'turn' | 'proactive';
  sessionId: string;
  persistence: 'incremental' | 'done-only';
  corsAllowedOrigins: readonly string[];
  corsAllowAllWhenEmpty: boolean;
  load: () => Promise<{
    session: { stateSnapshot: AgentWireState };
    persist: (
      finalState: AgentWireState,
      newMessages: AgentMessage[],
    ) => Promise<unknown>;
  }>;
  agent: (
    state: AgentWireState,
    signal: AbortSignal,
  ) => AsyncIterable<
    | { type: 'message'; data: AgentStreamMessageEvent }
    | { type: 'done'; data: { state: AgentWireState; messages: AgentMessage[] } }
  >;
}

async function runSseProxy(
  app: import('fastify').FastifyInstance,
  request: import('fastify').FastifyRequest,
  reply: import('fastify').FastifyReply,
  ctx: SseProxyContext,
): Promise<void> {
  const abort = new AbortController();
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  // Set once SSE headers are on the wire; before that the request must
  // behave like a normal (non-SSE) failed/successful HTTP call.
  let streaming = false;

  try {
    if (ctx.persistence === 'incremental') {
      // Serialize turns per session: abort the previous in-flight turn and
      // await its cleanup, so version-guarded persists never race. The
      // registration also marks the session busy so the nudge endpoint
      // skips it mid-turn instead of colliding with our commits.
      await supersedeInFlightTurn(ctx.sessionId, { abort, settled });
    }

    const { session, persist } = await ctx.load();
    if (ctx.kind === "proactive" && isGroupScene(session.stateSnapshot)) throw badRequest("Group scenes advance when you send a message", "GROUP_FOLLOWUP_DISABLED");

    // We write directly to `reply.raw`, which bypasses Fastify's reply lifecycle
    // — including the @fastify/cors hook that would otherwise add CORS headers.
    // Echo allowed request origins manually so browsers don't block the SSE
    // response once the preflight OPTIONS has already succeeded.
    const headers: Record<string, string> = {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    };
    const origin = request.headers.origin;
    if (
      typeof origin === 'string' &&
      origin.length > 0 &&
      isCorsOriginAllowed(origin, ctx.corsAllowedOrigins, ctx.corsAllowAllWhenEmpty)
    ) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers.Vary = 'Origin';
    }

    reply.raw.writeHead(200, headers);
    streaming = true;

    // Detect the client hanging up mid-stream via the RESPONSE's `close`
    // (it fires when the connection terminates before our own `end()`).
    // `request.raw`'s close is NOT a reliable disconnect signal here: once
    // the request body has been fully consumed, Node may never emit it for
    // a mid-response connection teardown — which left abandoned turns
    // running (and persisting) to completion.
    reply.raw.once('close', () => abort.abort());

    const writeEvent = (type: string, data: unknown) => {
      reply.raw.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      let finalState: AgentWireState | null = null;
      for await (const event of ctx.agent(session.stateSnapshot, abort.signal)) {
        // Stop immediately once aborted (client hang-up or a superseding
        // turn) instead of draining events an agent may still produce
        // while its cancellation propagates.
        if (abort.signal.aborted) break;
        if (event.type === 'message') {
          const eventState = event.data.state;
          // Public speech is an allowlist: future internal fields must stay private.
          const publicEvent = {
            role: 'ai', content: event.data.content,
            event_id: event.data.event_id, actor_id: event.data.actor_id,
            actor_name: event.data.actor_name, typing_delay_sec: event.data.typing_delay_sec,
            message_index: event.data.message_index, is_followup: event.data.is_followup,
          };
          if (ctx.persistence === 'incremental' && eventState) {
            // Persist BEFORE forwarding: anything the client renders is
            // already durable, so an interrupt never loses it.
            await persist(eventState, eventState.messages ?? []);
          }
          writeEvent('message', publicEvent);
        } else if (event.type === 'done') {
          // Proactive turns are discarded on disconnect. Incremental text
          // and voice turns have already saved every forwarded message;
          // done only adds the final evaluation state.
          if (ctx.persistence === 'done-only' && abort.signal.aborted) {
            request.log.info(
              { kind: ctx.kind },
              'client disconnected before done; skipping persist',
            );
            return;
          }
          finalState = event.data.state;
          const persisted = await persist(event.data.state, event.data.messages ?? []);
          writeEvent('done', ctx.internal ? { state: event.data.state, session: persisted } : { session: persisted });
        }
      }
      if (!finalState && !abort.signal.aborted) {
        writeEvent('error', { message: 'Stream ended without done event' });
      }
    } catch (err) {
      if (abort.signal.aborted) {
        // Client-side interrupts abort the upstream fetch mid-turn — an
        // expected control flow, not a failure worth an error log.
        request.log.info({ kind: ctx.kind }, 'stream aborted by client');
      } else {
        request.log.error({ err, kind: ctx.kind }, 'SSE proxy failed');
        writeEvent('error', {
          message: err instanceof Error ? err.message : 'Stream failed',
          // Machine-readable code (e.g. TURN_CONFLICT) so streaming callers
          // can distinguish retryable persistence conflicts from hard errors.
          ...(err instanceof HttpError && err.code ? { code: err.code } : {}),
        });
      }
    }
  } finally {
    if (streaming) reply.raw.end();
    if (ctx.persistence === 'incremental') {
      clearInFlightTurn(ctx.sessionId, abort);
    }
    settle();
  }
}

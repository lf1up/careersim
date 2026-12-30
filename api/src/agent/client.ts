import { request } from 'undici';
import { createParser, type EventSourceMessage } from 'eventsource-parser';

import type {
  AgentConversationResponse,
  AgentDebriefResponse,
  AgentPersonasResponse,
  AgentSimulationDetail,
  AgentSimulationsResponse,
  AgentStreamEvent,
  AgentWireState,
  ProactiveTrigger,
} from './types.js';

export interface AgentAvatarResponse {
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Buffer | Uint8Array | string>;
}

import type { Locale, PracticeLocale } from './locales.js';

export interface AgentClient {
  health(): Promise<{ status: string }>;
  listSimulations(locale?: PracticeLocale): Promise<AgentSimulationsResponse>;
  getSimulation(slug: string, locale?: PracticeLocale): Promise<AgentSimulationDetail>;
  listPersonas(): Promise<AgentPersonasResponse>;
  getPersonaDefinition(slug: string): Promise<Record<string, unknown>>;
  getPersonaAvatar(args: { slug: string; signal?: AbortSignal }): Promise<AgentAvatarResponse>;
  initConversation(args: {
    simulationSlug: string;
    sessionId?: string;
    practiceLocale?: PracticeLocale;
  }): Promise<AgentConversationResponse>;
  turn(args: {
    state: AgentWireState;
    /** One or more user messages for this turn — each persists as its own bubble. */
    userMessages: string[];
  }): Promise<AgentConversationResponse>;
  proactive(args: {
    state: AgentWireState;
    triggerType: ProactiveTrigger;
  }): Promise<AgentConversationResponse>;
  /**
   * Generate a post-session debrief report from the current state. Read-only
   * on the agent side — the state is never mutated, so no snapshot round-trip.
   */
  debrief(args: { state: AgentWireState }): Promise<AgentDebriefResponse>;
  translateInsights(locale: Locale, texts: string[]): Promise<{ translations: string[] }>;
  streamTurn(args: {
    state: AgentWireState;
    /** One or more user messages for this turn — each persists as its own bubble. */
    userMessages: string[];
    signal?: AbortSignal;
  }): AsyncIterable<AgentStreamEvent>;
  streamProactive(args: {
    state: AgentWireState;
    triggerType: ProactiveTrigger;
    signal?: AbortSignal;
  }): AsyncIterable<AgentStreamEvent>;
}

export class AgentRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body: string,
  ) {
    super(message);
    this.name = 'AgentRequestError';
  }
}

export interface HttpAgentClientOptions {
  /**
   * Shared secret sent in the `X-Internal-Key` header on every
   * outbound request. Must match `AGENT_INTERNAL_KEY` on the agent
   * side. When empty/undefined the header is omitted — the agent
   * logs a warning and accepts everything, which keeps local dev
   * (and the pytest suite) working out of the box.
   */
  internalKey?: string;
}

/** Wall-clock budget for `/conversation/debrief` (LLM report generation). */
const DEBRIEF_TIMEOUT_MS = 120_000;

export class HttpAgentClient implements AgentClient {
  private readonly internalKey: string;

  constructor(
    private readonly baseUrl: string,
    options: HttpAgentClientOptions = {},
  ) {
    if (!baseUrl) {
      throw new Error('HttpAgentClient: baseUrl is required');
    }
    this.internalKey = options.internalKey ?? '';
  }

  private url(path: string): string {
    return new URL(path, this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`).toString();
  }

  /**
   * Merge caller-supplied headers with the internal-auth header (when
   * configured). Kept in one place so adding more header-level
   * concerns later (tracing, tenant id, …) doesn't require touching
   * every request site.
   */
  private headers(extra: Record<string, string>): Record<string, string> {
    const base: Record<string, string> = { ...extra };
    if (this.internalKey) {
      base['X-Internal-Key'] = this.internalKey;
    }
    return base;
  }

  private async postJson<T>(
    path: string,
    body: unknown,
    options: { signal?: AbortSignal } = {},
  ): Promise<T> {
    const res = await request(this.url(path), {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify(body),
      signal: options.signal,
    });
    const text = await res.body.text();
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new AgentRequestError(
        `agent POST ${path} failed (${res.statusCode})`,
        res.statusCode,
        text,
      );
    }
    return JSON.parse(text) as T;
  }

  private async getJson<T>(path: string): Promise<T> {
    const res = await request(this.url(path), {
      method: 'GET',
      headers: this.headers({}),
    });
    const text = await res.body.text();
    if (res.statusCode < 200 || res.statusCode >= 300) {
      throw new AgentRequestError(
        `agent GET ${path} failed (${res.statusCode})`,
        res.statusCode,
        text,
      );
    }
    return JSON.parse(text) as T;
  }

  health(): Promise<{ status: string }> {
    return this.getJson('/health');
  }

  listSimulations(locale?: PracticeLocale): Promise<AgentSimulationsResponse> {
    return this.getJson(locale ? `/simulations?locale=${locale}` : '/simulations');
  }

  getSimulation(slug: string, locale?: PracticeLocale): Promise<AgentSimulationDetail> {
    return this.getJson(`/simulations/${encodeURIComponent(slug)}${locale ? `?locale=${locale}` : ''}`);
  }

  listPersonas(): Promise<AgentPersonasResponse> {
    return this.getJson('/personas');
  }

  getPersonaDefinition(slug: string): Promise<Record<string, unknown>> {
    return this.getJson(`/personas/${encodeURIComponent(slug)}/definition`);
  }

  async getPersonaAvatar(args: {
    slug: string;
    signal?: AbortSignal;
  }): Promise<AgentAvatarResponse> {
    const path = `/personas/${encodeURIComponent(args.slug)}/avatar`;
    const res = await request(this.url(path), {
      method: 'GET',
      headers: this.headers({}),
      signal: args.signal,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      const text = await res.body.text();
      throw new AgentRequestError(
        `agent GET ${path} failed (${res.statusCode})`,
        res.statusCode,
        text,
      );
    }
    return {
      headers: res.headers,
      body: res.body,
    };
  }

  initConversation(args: {
    simulationSlug: string;
    sessionId?: string;
    practiceLocale?: PracticeLocale;
  }): Promise<AgentConversationResponse> {
    return this.postJson('/conversation/init', {
      simulation_slug: args.simulationSlug,
      session_id: args.sessionId,
      practice_locale: args.practiceLocale,
    });
  }

  turn(args: {
    state: AgentWireState;
    userMessages: string[];
  }): Promise<AgentConversationResponse> {
    return this.postJson('/conversation/turn', {
      state: args.state,
      user_messages: args.userMessages,
    });
  }

  proactive(args: {
    state: AgentWireState;
    triggerType: ProactiveTrigger;
  }): Promise<AgentConversationResponse> {
    return this.postJson('/conversation/proactive', {
      state: args.state,
      trigger_type: args.triggerType,
    });
  }

  debrief(args: { state: AgentWireState }): Promise<AgentDebriefResponse> {
    // Debrief is an on-demand LLM call; bound it well under undici's 300s
    // default so a hung agent cannot pin API workers indefinitely.
    return this.postJson(
      '/conversation/debrief',
      { state: args.state },
      { signal: AbortSignal.timeout(DEBRIEF_TIMEOUT_MS) },
    );
  }

  translateInsights(locale: Locale, texts: string[]): Promise<{ translations: string[] }> {
    return this.postJson('/analytics/insights/translate', { locale, texts }, { signal: AbortSignal.timeout(15_000) });
  }

  async *streamTurn(args: {
    state: AgentWireState;
    userMessages: string[];
    signal?: AbortSignal;
  }): AsyncIterable<AgentStreamEvent> {
    yield* this.postSSE('/conversation/turn/stream', {
      state: args.state,
      user_messages: args.userMessages,
    }, args.signal);
  }

  async *streamProactive(args: {
    state: AgentWireState;
    triggerType: ProactiveTrigger;
    signal?: AbortSignal;
  }): AsyncIterable<AgentStreamEvent> {
    yield* this.postSSE('/conversation/proactive/stream', {
      state: args.state,
      trigger_type: args.triggerType,
    }, args.signal);
  }

  private async *postSSE(
    path: string,
    body: unknown,
    signal: AbortSignal | undefined,
  ): AsyncIterable<AgentStreamEvent> {
    const res = await request(this.url(path), {
      method: 'POST',
      headers: this.headers({
        'content-type': 'application/json',
        accept: 'text/event-stream',
      }),
      body: JSON.stringify(body),
      signal,
    });
    if (res.statusCode < 200 || res.statusCode >= 300) {
      const text = await res.body.text();
      throw new AgentRequestError(
        `agent POST ${path} failed (${res.statusCode})`,
        res.statusCode,
        text,
      );
    }
    yield* parseAgentSSE(res.body);
  }
}

/**
 * Convert a raw SSE byte stream into typed agent events.
 *
 * The agent emits:
 *   event: message   data: <AgentStreamMessageEvent JSON>
 *   event: done      data: <AgentStreamDoneEvent JSON>
 */
export async function* parseAgentSSE(
  source: AsyncIterable<Buffer | Uint8Array | string>,
): AsyncIterable<AgentStreamEvent> {
  const queue: AgentStreamEvent[] = [];
  const parser = createParser({
    onEvent: (event: EventSourceMessage) => {
      if (!event.event || !event.data) return;
      try {
        const data = JSON.parse(event.data);
        if (event.event === 'message') {
          queue.push({ type: 'message', data });
        } else if (event.event === 'done') {
          queue.push({ type: 'done', data });
        }
      } catch {
        /* ignore malformed event */
      }
    },
  });

  const decoder = new TextDecoder();
  for await (const chunk of source) {
    const text =
      typeof chunk === 'string' ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
    parser.feed(text);
    while (queue.length > 0) {
      yield queue.shift()!;
    }
  }
  while (queue.length > 0) {
    yield queue.shift()!;
  }
}

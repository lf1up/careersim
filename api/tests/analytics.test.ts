import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { sessions } from '../src/db/schema.js';
import type { AgentGoalProgress } from '../src/agent/types.js';
import {
  buildTestApp,
  registerAndAuth,
  type TestHarness,
} from './helpers/build-test-app.js';

const SLUG = 'behavioral-interview-brenda';
const SLUG_2 = 'tech-cultural-fit';

describe('GET /analytics/overview', () => {
  let h: TestHarness;
  beforeEach(async () => {
    h = await buildTestApp();
  });
  afterEach(async () => {
    await h.close();
  });

  async function createSession(authHeader: Record<string, string>, slug = SLUG) {
    const res = await h.app.inject({
      method: 'POST',
      url: '/v1/sessions',
      payload: { simulation_slug: slug },
      headers: authHeader,
    });
    expect(res.statusCode, res.body).toBe(201);
    return res.json();
  }

  async function sendMessage(
    authHeader: Record<string, string>,
    sessionId: string,
    content: string,
  ) {
    const res = await h.app.inject({
      method: 'POST',
      url: `/v1/sessions/${sessionId}/messages`,
      payload: { content },
      headers: authHeader,
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  async function getOverview(authHeader: Record<string, string>, locale?: 'en' | 'ru') {
    const res = await h.app.inject({
      method: 'GET',
      url: locale ? `/v1/analytics/overview?locale=${locale}` : '/v1/analytics/overview',
      headers: authHeader,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  }

  /** Write goal_progress directly into the session's state snapshot. */
  async function setGoalProgress(sessionId: string, progress: AgentGoalProgress[]) {
    const [row] = await h.db.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1);
    if (!row) throw new Error(`session not found: ${sessionId}`);
    await h.db.db
      .update(sessions)
      .set({ stateSnapshot: { ...row.stateSnapshot, goal_progress: progress } })
      .where(eq(sessions.id, sessionId));
  }

  /** Force snapshot title and createdAt so per-simulation order is stable. */
  async function setTitle(sessionId: string, title: unknown, createdAt: Date) {
    const [row] = await h.db.db
      .select()
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .limit(1);
    if (!row) throw new Error(`session not found: ${sessionId}`);
    const simulation = { ...row.stateSnapshot.simulation };
    if (title === undefined) delete simulation.title;
    else simulation.title = title;
    await h.db.db
      .update(sessions)
      .set({ createdAt, stateSnapshot: { ...row.stateSnapshot, simulation } })
      .where(eq(sessions.id, sessionId));
  }

  it('requires authentication', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/v1/analytics/overview' });
    expect(res.statusCode).toBe(401);
  });

  it('keeps open conversations in usage totals but excludes their stale goals from scoring', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const practice = await createSession(authHeader);
    const open = await createSession(authHeader);
    const openOnly = await createSession(authHeader, SLUG_2);
    await setGoalProgress(practice.id, [{ goalNumber: 1, status: 'achieved' }]);
    for (const session of [open, openOnly]) {
      await h.db.db.update(sessions).set({ stateSnapshot: {
        simulation: { evaluationMode: 'open' },
        goal_progress: [
          { goalNumber: 1, status: 'achieved' },
          { goalNumber: 2, status: 'not_started' },
          { goalNumber: 3, status: 'not_started' },
        ],
      } }).where(eq(sessions.id, session.id));
    }
    const body = await getOverview(authHeader);
    expect(body.totals.sessions).toBe(3);
    expect(body.goals).toEqual({ achieved: 1, total: 1, completed_sessions: 1, completable_sessions: 1, completion_rate: 1 });
    expect(body.per_simulation.find((row: { simulation_slug: string }) => row.simulation_slug === SLUG)).toMatchObject({ sessions: 2, completed_sessions: 1, best_goals_achieved: 1, goals_required: 1 });
    expect(body.per_simulation.find((row: { simulation_slug: string }) => row.simulation_slug === SLUG_2)).toMatchObject({ sessions: 1, completed_sessions: 0, best_goals_achieved: 0, goals_required: 0 });
  });

  it('returns zeroed stats for a fresh user', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const body = await getOverview(authHeader);

    expect(body.totals).toEqual({
      sessions: 0,
      simulations_tried: 0,
      messages: 0,
      user_messages: 0,
      practice_seconds: 0,
      voice_seconds: 0,
    });
    expect(body.goals.completion_rate).toBeNull();
    expect(body.reports.analyzed_sessions).toBe(0);
    expect(body.reports.average_overall).toBeNull();
    expect(body.per_simulation).toEqual([]);
  });

  it('aggregates deterministic totals across sessions', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const a = await createSession(authHeader, SLUG);
    const b = await createSession(authHeader, SLUG_2);
    await sendMessage(authHeader, a.id, 'hello');
    await sendMessage(authHeader, a.id, 'again');
    await sendMessage(authHeader, b.id, 'hi there');

    const body = await getOverview(authHeader);
    expect(body.totals.sessions).toBe(2);
    expect(body.totals.simulations_tried).toBe(2);
    // Session a: opener + 2×(human+ai) = 5; session b: opener + human + ai = 3.
    expect(body.totals.messages).toBe(8);
    expect(body.totals.user_messages).toBe(3);
  });

  it('computes goal totals and completion rate from goal_progress snapshots', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const a = await createSession(authHeader, SLUG);
    const b = await createSession(authHeader, SLUG_2);
    const c = await createSession(authHeader, SLUG);

    // a: fully completed (2/2 required; optional ignored).
    await setGoalProgress(a.id, [
      { goalNumber: 1, status: 'achieved', isOptional: false },
      { goalNumber: 2, status: 'achieved', isOptional: false },
      { goalNumber: 3, status: 'not_started', isOptional: true },
    ]);
    // b: partial (1/2 required).
    await setGoalProgress(b.id, [
      { goalNumber: 1, status: 'achieved', isOptional: false },
      { goalNumber: 2, status: 'in_progress', isOptional: false },
    ]);
    // c: no tracked goals — excluded from the completion denominator.
    await setGoalProgress(c.id, []);

    const body = await getOverview(authHeader);
    expect(body.goals.achieved).toBe(3);
    expect(body.goals.total).toBe(4);
    expect(body.goals.completed_sessions).toBe(1);
    expect(body.goals.completable_sessions).toBe(2);
    expect(body.goals.completion_rate).toBe(0.5);
  });

  it('aggregates skill averages, trend, and tones from cached reports only', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const a = await createSession(authHeader, SLUG);
    const b = await createSession(authHeader, SLUG_2);
    await sendMessage(authHeader, a.id, 'hello');
    await sendMessage(authHeader, b.id, 'hi');

    // Generate a report for `a` only.
    const report = await h.app.inject({
      method: 'GET',
      url: `/v1/sessions/${a.id}/report`,
      headers: authHeader,
    });
    expect(report.statusCode, report.body).toBe(200);

    const body = await getOverview(authHeader);
    expect(body.reports.analyzed_sessions).toBe(1);
    expect(body.reports.total_sessions).toBe(2);
    // FakeAgent's report has overall_score 74.
    expect(body.reports.average_overall).toBe(74);
    const byKey = Object.fromEntries(
      body.reports.skill_averages.map((s: { key: string; average: number }) => [
        s.key,
        s.average,
      ]),
    );
    expect(byKey.clarity).toBe(72);
    expect(byKey.goal_outcome).toBe(85);
    expect(body.reports.trend).toHaveLength(1);
    expect(body.reports.trend[0]).toMatchObject({
      session_id: a.id,
      simulation_slug: SLUG,
      overall_score: 74,
    });
    expect(body.reports.tones).toEqual([{ tone: 'composed', count: 1 }]);
    expect(body.reports.top_strengths).toEqual([{ text: 'Clear structure', count: 1 }]);
  });

  it('localizes cached insights, preserves counts and originals, and reuses the translation', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const session = await createSession(authHeader);
    await sendMessage(authHeader, session.id, 'hello');
    const report = await h.app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/report`, headers: authHeader });
    const original = report.json().report;
    await h.db.db.update(sessions).set({ report: {
      ...original, strengths: ['Clear structure', 'Чёткая формулировка'],
    } }).where(eq(sessions.id, session.id));
    const translations: Record<string, string> = {
      'Clear structure': 'Ясная структура',
      'Reduce hedging': 'Меньше слов неуверенности',
      composed: 'спокойный',
    };
    const translate = vi.spyOn(h.agent, 'translateInsights')
      .mockRejectedValueOnce(new Error('Agent unavailable'))
      .mockImplementation(async (_locale, texts) => ({ translations: texts.map(text => translations[text]!) }));

    const fallback = await getOverview(authHeader, 'ru');
    expect(fallback.reports.translation_unavailable).toBe(true);
    expect(fallback.reports.tones).toEqual([{ tone: 'composed', count: 1 }]);

    const [localized, repeated] = await Promise.all([getOverview(authHeader, 'ru'), getOverview(authHeader, 'ru')]);
    expect(localized.reports).toMatchObject({
      average_overall: 74,
      tones: [{ tone: 'спокойный', count: 1 }],
      top_strengths: [{ text: 'Чёткая формулировка', count: 1 }, { text: 'Ясная структура', count: 1 }],
      top_improvement_areas: [{ text: 'Меньше слов неуверенности', count: 1 }],
    });
    expect(localized.reports.translation_unavailable).toBeUndefined();
    expect(repeated.reports).toEqual(localized.reports);
    expect(translate).toHaveBeenCalledTimes(2);
    expect(translate).toHaveBeenLastCalledWith('ru', ['Clear structure', 'Reduce hedging', 'composed']);
    const saved = await h.app.inject({ method: 'GET', url: `/v1/sessions/${session.id}/report`, headers: authHeader });
    expect(saved.json().report.strengths).toEqual(['Clear structure', 'Чёткая формулировка']);
    expect((await getOverview(authHeader)).reports.tones).toEqual([{ tone: 'composed', count: 1 }]);
  });

  it('builds a per-simulation breakdown', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const a = await createSession(authHeader, SLUG);
    const b = await createSession(authHeader, SLUG);
    await createSession(authHeader, SLUG_2);

    await setGoalProgress(a.id, [
      { goalNumber: 1, status: 'achieved', isOptional: false },
    ]);
    await setGoalProgress(b.id, [
      { goalNumber: 1, status: 'in_progress', isOptional: false },
    ]);

    const body = await getOverview(authHeader);
    expect(body.per_simulation).toHaveLength(2);
    const brenda = body.per_simulation.find(
      (s: { simulation_slug: string }) => s.simulation_slug === SLUG,
    );
    expect(brenda).toMatchObject({
      sessions: 2,
      completed_sessions: 1,
      best_goals_achieved: 1,
      goals_required: 1,
    });
  });

  it('backfills a blank simulation title from a later session of the same slug', async () => {
    const { authHeader } = await registerAndAuth(h.app);
    const blank = await createSession(authHeader, SLUG);
    const untitled = await createSession(authHeader, SLUG);
    const titled = await createSession(authHeader, SLUG);
    await setTitle(blank.id, '   ', new Date('2020-01-01T00:00:00Z'));
    await setTitle(untitled.id, undefined, new Date('2020-01-02T00:00:00Z'));
    await h.db.db
      .update(sessions)
      .set({ createdAt: new Date('2020-01-03T00:00:00Z') })
      .where(eq(sessions.id, titled.id));

    const body = await getOverview(authHeader);
    const row = body.per_simulation.find(
      (entry: { simulation_slug: string }) => entry.simulation_slug === SLUG,
    );
    expect(row).toMatchObject({
      sessions: 3,
      simulation_title: 'Behavioral Interview',
    });
  });

  it("never leaks another user's sessions", async () => {
    const alice = await registerAndAuth(h.app, 'alice@example.com');
    const bob = await registerAndAuth(h.app, 'bob@example.com');
    const session = await createSession(alice.authHeader);
    await sendMessage(alice.authHeader, session.id, 'hello');

    const body = await getOverview(bob.authHeader);
    expect(body.totals.sessions).toBe(0);
    expect(body.totals.messages).toBe(0);
  });
});

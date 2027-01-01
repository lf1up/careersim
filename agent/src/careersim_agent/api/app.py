"""FastAPI application for production message-based communication.

The backend sends full ConversationState + a command; the agent runs the graph
and returns the updated state.  No sessions are held in memory — the backend
owns all persistence.

Two flavours per operation:
  - Batch (POST /conversation/turn)        — returns once the full graph completes.
  - Stream (POST /conversation/turn/stream) — returns Server-Sent Events as each
    AI message is generated, with typing-delay metadata so the backend can
    replay them to the frontend in real time.
"""

import hmac
import json
import logging
from typing import Annotated, Any, Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from ..locales import PracticeLocale
from .. import __version__
from ..config import get_settings
from ..services.conversation_service import (
    ConversationService,
    MessageEvent,
    deserialize_state,
    get_conversation_service,
    serialize_state,
)
from ..services.data_loader import get_persona_avatar_path, load_persona
from ..services.persona_sync import ensure_personas_synced

logger = logging.getLogger(__name__)


# -- Internal API authentication ---------------------------------------------

# Header used by the Node/Fastify API to authenticate itself to the agent.
# Paired with the `AGENT_INTERNAL_KEY` env var on both sides. The path is
# deliberately short + namespaced to "internal" so it's immediately obvious
# this isn't a user-facing credential.
_INTERNAL_KEY_HEADER = "X-Internal-Key"

# `/health` stays open so Docker healthchecks, load balancers, and on-call
# scripts can probe liveness without distributing the shared secret to
# infrastructure that otherwise has no reason to hold it. The endpoint
# returns a bare `{"status": "ok"}` and exposes no domain data.
_INTERNAL_KEY_EXEMPT_PATHS = frozenset({"/health"})


async def require_internal_key(
    request: Request,
    x_internal_key: Optional[str] = Header(default=None, alias=_INTERNAL_KEY_HEADER),
) -> None:
    """FastAPI dependency that gates non-exempt routes on a shared secret.

    Applied globally via ``FastAPI(dependencies=[...])`` in
    :func:`create_api_app`.  When the configured key is empty (unset
    env var) the agent runs in "dev mode" — it logs a one-line warning
    on first request and accepts everything. This keeps local `pytest`,
    the Gradio console, and single-service dev sessions trivial. Under
    ``ENVIRONMENT``/``NODE_ENV=production`` an unset key fails closed
    instead: every gated route returns 503.

    Comparison uses :func:`hmac.compare_digest` to avoid trivially
    leaking key length / prefix via response-time side channels, even
    though this surface is intended to live on a private network.
    """
    if request.url.path in _INTERNAL_KEY_EXEMPT_PATHS:
        return

    settings = get_settings()
    expected = settings.agent_internal_key
    if not expected:
        if settings.environment == "production":
            # Fail closed: an unset key must never mean "open to everyone".
            logger.error("AGENT_INTERNAL_KEY is unset in production — refusing request")
            raise HTTPException(
                status_code=503,
                detail="Agent is not configured for production use",
            )
        # Don't spam the logs on every request — emit a single warning
        # the first time we notice the unset key, then stay quiet.
        if not getattr(require_internal_key, "_warned_unset", False):
            logger.warning(
                "AGENT_INTERNAL_KEY is not set — accepting all requests. "
                "Set it in production so only the API service can reach the agent."
            )
            require_internal_key._warned_unset = True  # type: ignore[attr-defined]
        return

    provided = x_internal_key or ""
    if not hmac.compare_digest(provided, expected):
        # 401 vs 403: we treat a missing/wrong key as "unauthenticated",
        # matching how we'd reject an anonymous caller at the edge.
        raise HTTPException(status_code=401, detail="Invalid or missing internal API key")


# -- Request / Response schemas -----------------------------------------------

class InitRequest(BaseModel):
    """Initialise a new conversation. The backend supplies the session_id."""
    simulation_slug: str
    session_id: Optional[str] = None
    practice_locale: PracticeLocale | None = None


class TurnRequest(BaseModel):
    """Run one user-message turn through the graph.

    Exactly one of ``user_message`` / ``user_messages`` should be set.
    ``user_messages`` carries a multi-message turn (rapid chat sends or
    voice utterances split by pauses): each item is persisted as its own
    human bubble while the persona composes a single reply to the batch.
    """
    state: dict[str, Any]
    user_message: Optional[str] = None
    user_messages: Optional[list[str]] = None

    def resolved_messages(self) -> list[str]:
        """Normalize the two input shapes into a non-empty list or raise."""
        items = (
            self.user_messages
            if self.user_messages is not None
            else ([self.user_message] if self.user_message is not None else [])
        )
        cleaned = [m.strip() for m in items if isinstance(m, str) and m.strip()]
        if not cleaned:
            raise HTTPException(
                status_code=422,
                detail="user_message or user_messages (non-empty) is required",
            )
        return cleaned


class ProactiveRequest(BaseModel):
    """Trigger a proactive message (start / inactivity / followup)."""
    state: dict[str, Any]
    trigger_type: Literal["start", "inactivity", "followup"]


class ConversationResponse(BaseModel):
    """Unified response for all conversation operations."""
    state: dict[str, Any] = Field(description="Updated ConversationState (wire format)")
    messages: list[dict[str, str]] = Field(description="Flat message list for convenience")
    goal_progress: list[dict[str, Any]] = Field(default_factory=list)
    analysis: dict[str, Any] = Field(default_factory=dict)


class DebriefRequest(BaseModel):
    """Generate a post-session debrief report from a wire-format state.

    The state is consumed read-only — debriefs never mutate conversation
    history, so the response carries just the report."""
    state: dict[str, Any]


class DebriefResponse(BaseModel):
    report: dict[str, Any] = Field(
        description="Structured debrief report (skills, tone, advice, key moments)",
    )


class TranslateInsightsRequest(BaseModel):
    locale: PracticeLocale
    texts: list[Annotated[str, Field(min_length=1, max_length=2000)]] = Field(min_length=1, max_length=20)


class TranslateInsightsResponse(BaseModel):
    translations: list[str]


class SimulationParticipant(BaseModel):
    actor_id: str
    name: str
    persona_slug: str
    role: str


class SimulationItem(BaseModel):
    """Summary row for the /simulations listing."""
    slug: str
    title: str
    participants: list[SimulationParticipant] = Field(default_factory=list)
    persona_name: str
    persona_slug: Optional[str] = None
    avatar_url: Optional[str] = None
    description: Optional[str] = None
    difficulty: Optional[int] = None
    estimated_duration_minutes: Optional[int] = None
    goal_count: Optional[int] = None
    skills_to_learn: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)


class SimulationsResponse(BaseModel):
    simulations: list[SimulationItem]


class SimulationGoal(BaseModel):
    """Public-safe goal card (no scoring thresholds)."""
    goal_number: int
    title: str
    description: str
    key_behaviors: list[str] = Field(default_factory=list)
    success_indicators: list[str] = Field(default_factory=list)
    is_optional: bool = False


class SimulationSuccessCriteria(BaseModel):
    communication: list[str] = Field(default_factory=list)
    problem_solving: list[str] = Field(default_factory=list)
    emotional: list[str] = Field(default_factory=list)


class SimulationDetail(BaseModel):
    """Full user-facing simulation detail.

    Deliberately excludes fields that drive internal scoring or private
    persona roleplay (``evaluationConfig``, ``personality``,
    ``hiddenMotivation``, ``conversationStyle``).
    """
    slug: str
    title: str
    description: str
    scenario: str
    objectives: list[str] = Field(default_factory=list)
    participants: list[SimulationParticipant] = Field(default_factory=list)
    persona_name: str
    persona_slug: Optional[str] = None
    avatar_url: Optional[str] = None
    persona_role: Optional[str] = None
    persona_category: Optional[str] = None
    persona_difficulty_level: Optional[int] = None
    difficulty: Optional[int] = None
    estimated_duration_minutes: Optional[int] = None
    skills_to_learn: list[str] = Field(default_factory=list)
    tags: list[str] = Field(default_factory=list)
    success_criteria: SimulationSuccessCriteria = Field(
        default_factory=SimulationSuccessCriteria,
    )
    conversation_goals: list[SimulationGoal] = Field(default_factory=list)


class PersonaItem(BaseModel):
    """Public-safe persona summary (no internal roleplay fields)."""
    slug: str
    name: str
    role: str
    category: str
    difficulty_level: int
    avatar_url: Optional[str] = None


class PersonasResponse(BaseModel):
    personas: list[PersonaItem]


# -- Helpers ------------------------------------------------------------------

def _build_response(svc_state: dict) -> ConversationResponse:
    """Build a ConversationResponse from the post-graph ConversationState."""
    wire = serialize_state(svc_state)
    return ConversationResponse(
        state=wire,
        messages=wire.get("messages", []),
        goal_progress=wire.get("goal_progress", []),
        analysis={
            "user_sentiment": wire.get("last_user_sentiment"),
            "user_emotion": wire.get("last_user_emotion"),
            "ai_sentiment": wire.get("last_ai_sentiment"),
            "ai_emotion": wire.get("last_ai_emotion"),
        },
    )


def _sse_event(event_type: str, data: dict) -> str:
    """Format a single Server-Sent Event."""
    payload = json.dumps(data, default=str)
    return f"event: {event_type}\ndata: {payload}\n\n"


def _message_event_to_sse(event: MessageEvent) -> str:
    """Convert a MessageEvent into an SSE 'message' event."""
    return _sse_event("message", {
        "content": event.content,
        "event_id": event.event_id,
        "actor_id": event.actor_id,
        "actor_name": event.actor_name,
        "node": event.node,
        "typing_delay_sec": round(event.typing_delay_sec, 2),
        "message_index": event.message_index,
        "is_followup": event.is_followup,
        "goal_progress": event.state.get("goal_progress", []),
        "analysis": {
            "user_sentiment": event.state.get("last_user_sentiment"),
            "user_emotion": event.state.get("last_user_emotion"),
            "ai_sentiment": event.state.get("last_ai_sentiment"),
            "ai_emotion": event.state.get("last_ai_emotion"),
        },
        # Full state snapshot at this point in the graph. Lets the API
        # persist each streamed message incrementally, so a client that
        # abandons the turn mid-burst keeps everything already delivered.
        # Consumers that don't need it (voice worker, web client) can
        # ignore it — the field is additive.
        "state": serialize_state(event.state),
    })


def _done_event_to_sse(state: dict) -> str:
    """Final SSE event with the complete updated state."""
    wire = serialize_state(state)
    return _sse_event("done", {
        "state": wire,
        "messages": wire.get("messages", []),
        "goal_progress": wire.get("goal_progress", []),
    })


# -- App factory --------------------------------------------------------------

def create_api_app() -> FastAPI:
    # Crash loudly at boot rather than serve an unauthenticated agent.
    settings = get_settings()
    if settings.environment == "production" and not settings.agent_internal_key:
        raise RuntimeError(
            "AGENT_INTERNAL_KEY must be set when ENVIRONMENT/NODE_ENV is "
            "'production' — otherwise the agent accepts unauthenticated "
            "requests from anyone who can reach it."
        )

    # Pull persona / simulation data from S3 when the feature flag is on
    # (no-op otherwise). Gradio / voice sync from their own run_* paths
    # in main.py; this covers --serve api and direct app factories
    # (e.g. uvicorn target = create_api_app) with a single sync.
    ensure_personas_synced()

    app = FastAPI(
        title="CareerSIM Agent API",
        description="Stateless, message-based conversation agent",
        version=__version__,
        # Global dependency: every route except `/health` requires a
        # matching `X-Internal-Key` header when the agent is configured
        # with a non-empty `AGENT_INTERNAL_KEY`. See
        # `require_internal_key` above for the dev-mode fallback.
        dependencies=[Depends(require_internal_key)],
    )

    # -- Health & catalogue ---------------------------------------------------

    @app.get("/health")
    async def health():
        return {"status": "ok", "version": __version__}

    @app.get("/simulations", response_model=SimulationsResponse)
    async def list_simulations(locale: PracticeLocale = "en"):
        svc = get_conversation_service()
        return SimulationsResponse(
            simulations=[SimulationItem(**s) for s in svc.list_simulations(locale)],
        )

    @app.get("/simulations/{slug}", response_model=SimulationDetail)
    async def get_simulation(slug: str, locale: PracticeLocale = "en"):
        """Return the full user-facing detail for a single simulation."""
        svc = get_conversation_service()
        try:
            return SimulationDetail(**svc.get_simulation(slug, locale))
        except ValueError as e:
            raise HTTPException(status_code=404, detail=str(e))

    @app.get("/personas", response_model=PersonasResponse)
    async def list_personas():
        svc = get_conversation_service()
        return PersonasResponse(
            personas=[PersonaItem(**p) for p in svc.list_personas()],
        )

    @app.get("/personas/{slug}/definition", dependencies=[Depends(require_internal_key)])
    async def get_persona_definition(slug: str):
        """Private definition for trusted authoring services; never publicly proxied."""
        if not get_settings().agent_internal_key:
            raise HTTPException(status_code=503, detail="Internal key required for persona definitions")
        try:
            return load_persona(slug)
        except ValueError:
            raise HTTPException(status_code=404, detail="Persona not found")

    @app.get("/personas/{slug}/avatar")
    async def get_persona_avatar(slug: str):
        path = get_persona_avatar_path(slug)
        if path is None:
            raise HTTPException(status_code=404, detail=f"No avatar for persona '{slug}'")
        return FileResponse(
            path,
            media_type="image/png",
            headers={"Cache-Control": "public, max-age=86400, stale-while-revalidate=604800"},
        )

    # -- Batch endpoints (return full result at once) -------------------------

    @app.post("/conversation/init", response_model=ConversationResponse)
    async def conversation_init(req: InitRequest):
        """Create initial state, optionally with the opening AI message."""
        try:
            svc = get_conversation_service()
            state = svc.init_session(
                simulation_slug=req.simulation_slug,
                session_id=req.session_id,
                practice_locale=req.practice_locale,
            )
            # `create_initial_state` already resolved "sometimes" into a
            # concrete start decision and stored it on the state.
            if state.get("proactive_trigger") == "start":
                state = svc.invoke_proactive(state, "start")
            return _build_response(state)
        except Exception as e:
            logger.error(f"conversation/init failed: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="Internal server error")

    @app.post("/conversation/turn", response_model=ConversationResponse)
    async def conversation_turn(req: TurnRequest):
        """Process one user-message turn (batch)."""
        # Validate outside the catch-all so a missing message stays a 422.
        user_messages = req.resolved_messages()
        try:
            svc = get_conversation_service()
            state = deserialize_state(req.state)
            state = svc.invoke_turn(state, user_messages)
            return _build_response(state)
        except Exception as e:
            logger.error(f"conversation/turn failed: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="Internal server error")

    @app.post("/conversation/proactive", response_model=ConversationResponse)
    async def conversation_proactive(req: ProactiveRequest):
        """Trigger a proactive message (batch)."""
        try:
            svc = get_conversation_service()
            state = deserialize_state(req.state)
            state = svc.invoke_proactive(state, req.trigger_type)
            return _build_response(state)
        except Exception as e:
            logger.error(f"conversation/proactive failed: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="Internal server error")

    @app.post("/conversation/debrief", response_model=DebriefResponse)
    async def conversation_debrief(req: DebriefRequest):
        """Generate a post-session debrief report (batch, read-only).

        Works directly on the wire-format state dict — no LangChain
        message reconstruction needed since the transcript is only read.
        Returns 422 when there is nothing to evaluate yet (no user
        messages) so the API can surface a clear "chat first" error
        instead of a generic failure.
        """
        from ..services.eval_service import DebriefGenerationError, get_eval_service

        messages = req.state.get("messages") or []
        has_human = any(
            isinstance(m, dict) and m.get("role") == "human" for m in messages
        )
        if not has_human:
            raise HTTPException(
                status_code=422,
                detail="Cannot generate a debrief before the user has sent a message",
            )
        try:
            report = get_eval_service().generate_debrief(req.state)
            return DebriefResponse(report=report)
        except DebriefGenerationError as e:
            logger.error(f"conversation/debrief failed: {e}")
            raise HTTPException(status_code=502, detail=str(e)) from e
        except Exception as e:
            logger.error(f"conversation/debrief failed: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="Internal server error") from e

    @app.post("/analytics/insights/translate", response_model=TranslateInsightsResponse)
    async def translate_insights(req: TranslateInsightsRequest):
        from ..services.eval_service import get_eval_service

        try:
            translations = await get_eval_service().translate_insights(req.locale, req.texts)
            return TranslateInsightsResponse(translations=translations)
        except Exception as exc:
            logger.warning("Analytics insight translation failed (%s)", type(exc).__name__)
            raise HTTPException(status_code=502, detail="Analytics translation unavailable") from exc

    # -- SSE streaming endpoints ----------------------------------------------

    @app.post("/conversation/init/stream")
    async def conversation_init_stream(req: InitRequest):
        """Stream the opening message(s) as SSE events."""
        try:
            svc = get_conversation_service()
            state = svc.init_session(
                simulation_slug=req.simulation_slug,
                session_id=req.session_id,
                practice_locale=req.practice_locale,
            )
            # See `create_initial_state`: "sometimes" is resolved once at
            # init and surfaced as `proactive_trigger == "start"`.
            starts = state.get("proactive_trigger") == "start"

            def generate():
                nonlocal state
                if starts:
                    last_state = state
                    for event in svc.stream_proactive(state, "start"):
                        last_state = event.state
                        if not event.is_final:
                            yield _message_event_to_sse(event)
                    yield _done_event_to_sse(last_state)
                else:
                    yield _done_event_to_sse(state)

            return StreamingResponse(generate(), media_type="text/event-stream")
        except Exception as e:
            logger.error(f"conversation/init/stream failed: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="Internal server error")

    @app.post("/conversation/turn/stream")
    async def conversation_turn_stream(req: TurnRequest):
        """Stream the AI response + any follow-ups as SSE events.

        Each ``event: message`` carries one AI message with ``typing_delay_sec``
        so the backend can replay timing to the frontend. The final
        ``event: done`` carries the complete updated state.
        """
        # Validate outside the catch-all so a missing message stays a 422.
        user_messages = req.resolved_messages()
        try:
            svc = get_conversation_service()
            state = deserialize_state(req.state)

            def generate():
                last_state = state
                for event in svc.stream_turn(state, user_messages):
                    last_state = event.state
                    if not event.is_final:
                        yield _message_event_to_sse(event)
                yield _done_event_to_sse(last_state)

            return StreamingResponse(generate(), media_type="text/event-stream")
        except Exception as e:
            logger.error(f"conversation/turn/stream failed: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="Internal server error")

    @app.post("/conversation/proactive/stream")
    async def conversation_proactive_stream(req: ProactiveRequest):
        """Stream proactive message(s) as SSE events."""
        try:
            svc = get_conversation_service()
            state = deserialize_state(req.state)

            def generate():
                last_state = state
                for event in svc.stream_proactive(state, req.trigger_type):
                    last_state = event.state
                    if not event.is_final:
                        yield _message_event_to_sse(event)
                yield _done_event_to_sse(last_state)

            return StreamingResponse(generate(), media_type="text/event-stream")
        except Exception as e:
            logger.error(f"conversation/proactive/stream failed: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="Internal server error")

    return app

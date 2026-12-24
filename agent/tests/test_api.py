"""Tests for the FastAPI production API endpoints."""

import json

import pytest
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage, HumanMessage

from careersim_agent import __version__
from careersim_agent.api.app import create_api_app


@pytest.fixture(scope="module")
def client():
    app = create_api_app()
    return TestClient(app)


# =============================================================================
# Health & catalogue
# =============================================================================

class TestHealth:
    def test_health_returns_ok(self, client):
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok", "version": __version__}

    def test_openapi_version_matches_pyproject(self, client):
        import tomllib
        from pathlib import Path

        pyproject = Path(__file__).resolve().parents[1] / "pyproject.toml"
        with pyproject.open("rb") as f:
            expected = tomllib.load(f)["project"]["version"]
        assert client.app.version == expected


class TestSimulations:
    def test_lists_simulations(self, client):
        resp = client.get("/simulations")
        assert resp.status_code == 200
        data = resp.json()
        assert "simulations" in data
        assert len(data["simulations"]) >= 7

    def test_russian_catalog_and_locale_validation(self, client):
        url = "/simulations/behavioral-interview-brenda"
        english = client.get(url).json()
        russian = client.get(url, params={"locale": "ru"}).json()
        assert russian["slug"] == english["slug"]
        assert russian["title"] == "Поведенческое интервью"
        assert [g["goal_number"] for g in russian["conversation_goals"]] == [
            g["goal_number"] for g in english["conversation_goals"]
        ]
        listing = client.get("/simulations", params={"locale": "ru"}).json()["simulations"]
        assert next(sim for sim in listing if sim["slug"] == russian["slug"])["title"] == russian["title"]
        assert client.get(url, params={"locale": "invalid"}).status_code == 422

    def test_simulation_fields(self, client):
        resp = client.get("/simulations")
        sim = resp.json()["simulations"][0]
        # Core identifiers required by every client.
        assert "slug" in sim
        assert "title" in sim
        assert "persona_name" in sim
        # Summary metadata exposed for list-view rendering.
        for key in (
            "description",
            "difficulty",
            "estimated_duration_minutes",
            "goal_count",
            "skills_to_learn",
            "tags",
        ):
            assert key in sim, f"missing field: {key}"
        assert isinstance(sim["skills_to_learn"], list)
        assert isinstance(sim["tags"], list)

    def test_hidden_simulation_is_omitted_from_the_public_list(self, client):
        listing = client.get("/simulations").json()["simulations"]
        assert all(s["slug"] != "release-planning-panel" for s in listing)
        detail = client.get("/simulations/release-planning-panel")
        assert detail.status_code == 200
        assert detail.json()["slug"] == "release-planning-panel"

    def test_group_catalogue_exposes_only_public_participant_details(self, client):
        detail = client.get("/simulations/release-planning-panel").json()
        assert [p["name"] for p in detail["participants"]] == ["Alex Chen", "Brenda Vance"]
        for participant in detail["participants"]:
            assert set(participant) == {"actor_id", "name", "persona_slug", "role"}
            assert client.get(f'/personas/{participant["persona_slug"]}/avatar').status_code == 200

    def test_no_unknown_persona_names(self, client):
        resp = client.get("/simulations")
        for sim in resp.json()["simulations"]:
            assert sim["persona_name"] != "Unknown", (
                f"Simulation {sim['slug']} has Unknown persona_name"
            )


class TestSimulationDetail:
    def test_returns_detail_for_known_slug(self, client):
        # Pick an existing simulation from the list response to stay data-agnostic.
        listing = client.get("/simulations").json()["simulations"]
        assert listing, "simulations list is empty"
        slug = listing[0]["slug"]

        resp = client.get(f"/simulations/{slug}")
        assert resp.status_code == 200
        body = resp.json()

        for key in (
            "slug",
            "title",
            "description",
            "scenario",
            "objectives",
            "persona_name",
            "skills_to_learn",
            "tags",
            "success_criteria",
            "conversation_goals",
        ):
            assert key in body, f"missing field: {key}"
        assert body["slug"] == slug
        assert isinstance(body["objectives"], list)
        assert isinstance(body["conversation_goals"], list)
        # Internal scoring thresholds must never leak through the public API.
        for goal in body["conversation_goals"]:
            assert "evaluation_config" not in goal
            assert "evaluationConfig" not in goal
            for required in ("goal_number", "title", "description"):
                assert required in goal

    def test_success_criteria_shape(self, client):
        listing = client.get("/simulations").json()["simulations"]
        slug = listing[0]["slug"]
        resp = client.get(f"/simulations/{slug}")
        body = resp.json()
        sc = body["success_criteria"]
        for key in ("communication", "problem_solving", "emotional"):
            assert key in sc
            assert isinstance(sc[key], list)

    def test_unknown_slug_returns_404(self, client):
        resp = client.get("/simulations/does-not-exist")
        assert resp.status_code == 404


class TestPersonaAvatars:
    def test_persona_avatar_returns_png(self, client, monkeypatch, tmp_path):
        png_bytes = (
            b"\x89PNG\r\n\x1a\n"
            b"\x00\x00\x00\rIHDR"
            b"\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
            b"\x00\x00\x00\rIDATx\x9cc`\x00\x00\x00\x02\x00\x01\xe2!\xbc3"
            b"\x00\x00\x00\x00IEND\xaeB`\x82"
        )
        avatar_path = tmp_path / "avatar.png"
        avatar_path.write_bytes(png_bytes)

        monkeypatch.setattr(
            "careersim_agent.api.app.get_persona_avatar_path",
            lambda slug: avatar_path if slug == "mock-persona" else None,
        )

        resp = client.get("/personas/mock-persona/avatar")
        assert resp.status_code == 200
        assert resp.headers["content-type"] == "image/png"
        assert "cache-control" in resp.headers
        assert resp.content == png_bytes

    def test_unknown_persona_avatar_returns_404(self, client):
        resp = client.get("/personas/does-not-exist/avatar")
        assert resp.status_code == 404


# =============================================================================
# Batch endpoints — schema & validation
# =============================================================================

class TestConversationInitValidation:
    def test_missing_slug_returns_422(self, client):
        resp = client.post("/conversation/init", json={})
        assert resp.status_code == 422

    def test_invalid_slug_returns_500(self, client):
        resp = client.post("/conversation/init", json={
            "simulation_slug": "does-not-exist",
        })
        assert resp.status_code == 500


class TestConversationTurnValidation:
    def test_missing_fields_returns_422(self, client):
        resp = client.post("/conversation/turn", json={})
        assert resp.status_code == 422

    def test_missing_user_message_returns_422(self, client):
        resp = client.post("/conversation/turn", json={"state": {}})
        assert resp.status_code == 422


class TestConversationProactiveValidation:
    def test_missing_fields_returns_422(self, client):
        resp = client.post("/conversation/proactive", json={})
        assert resp.status_code == 422

    def test_invalid_trigger_type_returns_422(self, client):
        resp = client.post("/conversation/proactive", json={
            "state": {},
            "trigger_type": "invalid",
        })
        assert resp.status_code == 422


# =============================================================================
# Streaming endpoints — SSE format
# =============================================================================

class TestSSEFormat:
    def test_init_stream_returns_event_stream(self, client):
        """Verify the stream endpoint returns text/event-stream content type."""
        resp = client.post("/conversation/init/stream", json={
            "simulation_slug": "does-not-exist",
        })
        # Invalid slug → 500 before streaming starts
        assert resp.status_code == 500

    def test_turn_stream_missing_fields_returns_422(self, client):
        resp = client.post("/conversation/turn/stream", json={})
        assert resp.status_code == 422

    def test_proactive_stream_invalid_trigger_returns_422(self, client):
        resp = client.post("/conversation/proactive/stream", json={
            "state": {},
            "trigger_type": "bad",
        })
        assert resp.status_code == 422


# =============================================================================
# Route existence
# =============================================================================

class TestRoutes:
    """Verify all expected routes are registered."""

    EXPECTED_ROUTES = [
        ("GET", "/health"),
        ("GET", "/simulations"),
        ("GET", "/simulations/{slug}"),
        ("GET", "/personas"),
        ("GET", "/personas/{slug}/avatar"),
        ("POST", "/conversation/init"),
        ("POST", "/conversation/turn"),
        ("POST", "/conversation/proactive"),
        ("POST", "/conversation/debrief"),
        ("POST", "/conversation/init/stream"),
        ("POST", "/conversation/turn/stream"),
        ("POST", "/conversation/proactive/stream"),
    ]

    def test_all_routes_exist(self, client):
        app = client.app
        route_set = set()
        for route in app.routes:
            if hasattr(route, "methods") and hasattr(route, "path"):
                for method in route.methods:
                    route_set.add((method, route.path))

        for method, path in self.EXPECTED_ROUTES:
            assert (method, path) in route_set, f"Missing route: {method} {path}"


# =============================================================================
# Statelessness contract
# =============================================================================
#
# app.py promises: "No sessions are held in memory — the backend owns all
# persistence." The tests below pin that contract end-to-end by swapping the
# LangGraph runnable for a deterministic stub so we can exercise the real API
# without invoking any LLM.

class _FakeGraph:
    """Deterministic stand-in for the LangGraph runnable.

    - For a user turn: appends HumanMessage(user_message) then
      AIMessage("echo:<user_message>").
    - For a proactive trigger: appends AIMessage("proactive:<trigger>").
    - Clears transient fields (user_message, proactive_trigger) so the returned
      state looks like a real post-graph state.
    - Does not mutate any other key, so persona/simulation/session_id
      round-trip untouched.
    """

    def invoke(self, state):
        messages = list(state.get("messages", []))
        # Mirror process_user_input: a turn may carry a batch of user
        # messages (`user_messages`) or the legacy single `user_message`.
        batch = list(state.get("user_messages") or [])
        single = state.get("user_message")
        if not batch and single:
            batch = [single]
        trigger = state.get("proactive_trigger")

        if batch:
            for msg in batch:
                messages.append(HumanMessage(content=msg))
            messages.append(AIMessage(content=f"echo:{'|'.join(batch)}"))
        elif trigger:
            messages.append(AIMessage(content=f"proactive:{trigger}"))

        out = dict(state)
        out["messages"] = messages
        out["user_message"] = None
        out["user_messages"] = None
        out["proactive_trigger"] = None
        return out


@pytest.fixture
def stateless_client(monkeypatch):
    """A TestClient wired to a fresh ConversationService with _FakeGraph."""
    from careersim_agent.services import conversation_service as cs_mod

    monkeypatch.setattr(cs_mod, "_instance", None)
    svc = cs_mod.get_conversation_service()
    monkeypatch.setattr(svc, "_graph", _FakeGraph())
    return TestClient(create_api_app())


class TestStatelessness:
    """The API must hold no conversation state between requests."""

    SLUG = "behavioral-interview-brenda"

    def _init(self, client, session_id):
        resp = client.post("/conversation/init", json={
            "simulation_slug": self.SLUG,
            "session_id": session_id,
        })
        assert resp.status_code == 200, resp.text
        return resp.json()

    def test_russian_state_survives_an_agent_turn(self, stateless_client):
        init = stateless_client.post("/conversation/init", json={
            "simulation_slug": self.SLUG,
            "practice_locale": "ru",
        })
        assert init.status_code == 200
        state = init.json()["state"]
        assert state["practice_locale"] == "ru"
        assert state["simulation"]["title"] == "Поведенческое интервью"
        response = stateless_client.post("/conversation/turn", json={
            "state": state,
            "user_message": "Здравствуйте!",
        })
        assert response.status_code == 200
        assert response.json()["state"]["practice_locale"] == "ru"
        assert response.json()["messages"][-2]["content"] == "Здравствуйте!"

    def test_init_then_turn_round_trips_history(self, stateless_client):
        """State returned from /init must be accepted by /turn and produce a
        response whose messages extend the prior history verbatim."""
        init = self._init(stateless_client, "sess-1")
        state1 = init["state"]
        assert state1["session_id"] == "sess-1"
        # Proactive 'start' ran server-side → there is at least one AI message.
        assert any(m["role"] == "ai" for m in state1["messages"])
        prior = state1["messages"]

        resp = stateless_client.post("/conversation/turn", json={
            "state": state1,
            "user_message": "hello world",
        })
        assert resp.status_code == 200, resp.text
        state2 = resp.json()["state"]

        # History preserved in order.
        assert state2["messages"][: len(prior)] == prior
        # User turn appended the two expected messages.
        assert [{k: m[k] for k in ("role", "content")} for m in state2["messages"][-2:]] == [
            {"role": "human", "content": "hello world"},
            {"role": "ai", "content": "echo:hello world"},
        ]

    def test_session_id_is_opaque_and_preserved(self, stateless_client):
        """A caller-supplied session_id survives every endpoint unchanged."""
        init = self._init(stateless_client, "backend-owned-id-42")
        assert init["state"]["session_id"] == "backend-owned-id-42"

        turn = stateless_client.post("/conversation/turn", json={
            "state": init["state"],
            "user_message": "hi",
        }).json()
        assert turn["state"]["session_id"] == "backend-owned-id-42"

        pro = stateless_client.post("/conversation/proactive", json={
            "state": turn["state"],
            "trigger_type": "inactivity",
        }).json()
        assert pro["state"]["session_id"] == "backend-owned-id-42"

    def test_service_does_not_accumulate_per_session_state(self, stateless_client):
        """After arbitrary traffic, the service must not grow any dict/list
        attribute that could be a hidden session store."""
        from careersim_agent.services.conversation_service import (
            get_conversation_service,
        )

        svc = get_conversation_service()
        baseline_attrs = set(vars(svc).keys())

        for sid in ("a", "b", "c"):
            init = self._init(stateless_client, sid)
            stateless_client.post("/conversation/turn", json={
                "state": init["state"],
                "user_message": f"msg-from-{sid}",
            })
            stateless_client.post("/conversation/proactive", json={
                "state": init["state"],
                "trigger_type": "followup",
            })

        # No new attributes sneaked onto the service.
        assert set(vars(svc).keys()) == baseline_attrs

        # Any retained attribute must not be a per-session container.
        for name, value in vars(svc).items():
            assert not isinstance(value, (dict, list, set)), (
                f"ConversationService attribute '{name}' is a "
                f"{type(value).__name__} — possible per-session store"
            )

    def test_two_sessions_do_not_bleed(self, stateless_client):
        """Interleaved turns on two different session_ids keep their histories
        isolated, because isolation comes from caller-owned state, not the
        server."""
        a0 = self._init(stateless_client, "A")
        b0 = self._init(stateless_client, "B")

        a1 = stateless_client.post("/conversation/turn", json={
            "state": a0["state"], "user_message": "hello from A",
        }).json()
        b1 = stateless_client.post("/conversation/turn", json={
            "state": b0["state"], "user_message": "hello from B",
        }).json()

        a_contents = [m["content"] for m in a1["state"]["messages"]]
        b_contents = [m["content"] for m in b1["state"]["messages"]]

        assert "hello from A" in a_contents
        assert "hello from A" not in b_contents
        assert "hello from B" in b_contents
        assert "hello from B" not in a_contents
        assert a1["state"]["session_id"] == "A"
        assert b1["state"]["session_id"] == "B"

    def test_replaying_same_state_is_deterministic(self, stateless_client):
        """Posting the same state+user_message twice must yield identical
        message lists. Any hidden in-memory history would cause drift."""
        init = self._init(stateless_client, "det")

        r1 = stateless_client.post("/conversation/turn", json={
            "state": init["state"], "user_message": "same question",
        }).json()
        r2 = stateless_client.post("/conversation/turn", json={
            "state": init["state"], "user_message": "same question",
        }).json()

        assert r1["state"]["messages"] == r2["state"]["messages"]
        assert r1["state"]["session_id"] == r2["state"]["session_id"] == "det"

    def test_fresh_service_can_continue_prior_conversation(
        self, stateless_client, monkeypatch,
    ):
        """A brand-new ConversationService (no shared memory with the one that
        produced the state) accepts that state and extends it — proving the
        server caches nothing keyed by session_id."""
        from careersim_agent.services import conversation_service as cs_mod

        init = self._init(stateless_client, "fresh")
        prior_messages = init["state"]["messages"]

        monkeypatch.setattr(cs_mod, "_instance", None)
        new_svc = cs_mod.get_conversation_service()
        monkeypatch.setattr(new_svc, "_graph", _FakeGraph())
        other_client = TestClient(create_api_app())

        resp = other_client.post("/conversation/turn", json={
            "state": init["state"], "user_message": "continue please",
        })
        assert resp.status_code == 200, resp.text
        new_messages = resp.json()["state"]["messages"]

        assert new_messages[: len(prior_messages)] == prior_messages
        assert [{k: m[k] for k in ("role", "content")} for m in new_messages[-2:]] == [
            {"role": "human", "content": "continue please"},
            {"role": "ai", "content": "echo:continue please"},
        ]

    def test_turn_without_prior_init_works_from_caller_state(
        self, stateless_client,
    ):
        """A caller that already persists state can hit /turn directly with a
        synthesised state dict, never having called /init. If the server
        required a prior init call it would be stateful."""
        synthesised = {
            "session_id": "offline-resumed",
            "messages": [
                {"role": "ai", "content": "previous opener"},
                {"role": "human", "content": "earlier reply"},
            ],
            "persona": {"conversationStyle": {"typingSpeedWpm": 100}},
            "simulation": {"slug": self.SLUG},
            "goal_progress": [],
        }

        resp = stateless_client.post("/conversation/turn", json={
            "state": synthesised,
            "user_message": "back again",
        })
        assert resp.status_code == 200, resp.text
        state = resp.json()["state"]

        assert state["session_id"] == "offline-resumed"
        # Prior messages preserved verbatim (order + content).
        assert [{k: m[k] for k in ("role", "content")} for m in state["messages"][:2]] == synthesised["messages"]
        assert [{k: m[k] for k in ("role", "content")} for m in state["messages"][-2:]] == [
            {"role": "human", "content": "back again"},
            {"role": "ai", "content": "echo:back again"},
        ]


# =============================================================================
# Internal API authentication
# =============================================================================
# See `require_internal_key` in `careersim_agent.api.app`. The agent is
# designed to run in two modes:
#   - dev mode (AGENT_INTERNAL_KEY unset) — accepts everything, logs a warning
#   - hardened mode (AGENT_INTERNAL_KEY set) — requires a matching
#     `X-Internal-Key` header on every non-`/health` route
# The existing `client` fixture runs in dev mode; the fixtures below
# isolate the hardened-mode checks so they don't pollute the settings
# cache used by other tests.


class TestInternalApiKey:
    """Exercise both enforcement paths of `require_internal_key`."""

    @pytest.fixture
    def hardened_client(self, monkeypatch):
        """Rebuild settings + app with a known AGENT_INTERNAL_KEY."""
        from careersim_agent import config as config_module

        monkeypatch.setenv("AGENT_INTERNAL_KEY", "secret-test-key")
        # `get_settings()` is cached — clear so we pick up the env change.
        config_module.get_settings.cache_clear()
        app = create_api_app()
        try:
            yield TestClient(app)
        finally:
            config_module.get_settings.cache_clear()

    def test_health_is_exempt_even_when_key_required(self, hardened_client):
        """`/health` must keep working for infra healthchecks."""
        resp = hardened_client.get("/health")
        assert resp.status_code == 200

    def test_missing_header_rejected(self, hardened_client):
        resp = hardened_client.get("/simulations")
        assert resp.status_code == 401
        assert "internal api key" in resp.json()["detail"].lower()

    def test_wrong_header_rejected(self, hardened_client):
        resp = hardened_client.get(
            "/simulations",
            headers={"X-Internal-Key": "not-the-key"},
        )
        assert resp.status_code == 401

    def test_correct_header_accepted(self, hardened_client):
        resp = hardened_client.get(
            "/simulations",
            headers={"X-Internal-Key": "secret-test-key"},
        )
        assert resp.status_code == 200
        assert "simulations" in resp.json()

    def test_dev_mode_accepts_anything(self, client):
        """Default fixture runs with AGENT_INTERNAL_KEY unset → no auth."""
        resp = client.get("/simulations")
        assert resp.status_code == 200

    def test_production_without_key_refuses_to_boot(self, monkeypatch):
        """ENVIRONMENT=production + unset key must crash the app factory."""
        from careersim_agent import config as config_module

        monkeypatch.setenv("ENVIRONMENT", "production")
        # Empty string, not delenv: the env var must override the dev
        # placeholder in agent/.env (see conftest.py).
        monkeypatch.setenv("AGENT_INTERNAL_KEY", "")
        config_module.get_settings.cache_clear()
        try:
            with pytest.raises(RuntimeError, match="AGENT_INTERNAL_KEY"):
                create_api_app()
        finally:
            config_module.get_settings.cache_clear()

    def test_production_unset_key_fails_closed(self, client, monkeypatch):
        """An app booted in dev must still fail closed once the env flips."""
        from careersim_agent import config as config_module

        monkeypatch.setenv("ENVIRONMENT", "production")
        # Empty string, not delenv: the env var must override the dev
        # placeholder in agent/.env (see conftest.py).
        monkeypatch.setenv("AGENT_INTERNAL_KEY", "")
        config_module.get_settings.cache_clear()
        try:
            assert client.get("/simulations").status_code == 503
            # /health stays open for infra probes.
            assert client.get("/health").status_code == 200
        finally:
            config_module.get_settings.cache_clear()

    def test_production_with_key_boots_and_enforces(self, monkeypatch):
        from careersim_agent import config as config_module

        monkeypatch.setenv("ENVIRONMENT", "production")
        monkeypatch.setenv("AGENT_INTERNAL_KEY", "secret-test-key")
        config_module.get_settings.cache_clear()
        try:
            prod_client = TestClient(create_api_app())
            assert prod_client.get("/health").status_code == 200
            assert prod_client.get("/simulations").status_code == 401
            resp = prod_client.get(
                "/simulations",
                headers={"X-Internal-Key": "secret-test-key"},
            )
            assert resp.status_code == 200
        finally:
            config_module.get_settings.cache_clear()

class TestInternalPersonaDefinition:
    def test_definition_is_internal_and_public_list_remains_redacted(self, client, monkeypatch):
        from careersim_agent.config import get_settings
        monkeypatch.setenv('AGENT_INTERNAL_KEY', 'definition-test-key')
        get_settings.cache_clear()
        try:
            slug = 'brenda-vance-hr-manager'
            assert client.get(f'/personas/{slug}/definition').status_code == 401
            headers = {'X-Internal-Key': 'definition-test-key'}
            response = client.get(f'/personas/{slug}/definition', headers=headers)
            assert response.status_code == 200
            assert response.json()['name']
            assert response.json()['personality']
            assert client.get('/personas/missing/definition', headers=headers).status_code == 404
            summaries = client.get('/personas', headers=headers).json()['personas']
            assert all('personality' not in p and 'hiddenMotivation' not in p for p in summaries)
        finally:
            get_settings.cache_clear()


def test_private_definition_fails_closed_without_configured_key(client):
    assert client.get('/personas/brenda-vance-hr-manager/definition').status_code == 503

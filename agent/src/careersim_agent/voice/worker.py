"""Voice-mode worker entry point.

Invoked by ``python -m careersim_agent.main --serve voice``. Loads
config, validates that voice is enabled, and either:

- Starts the LiveKit Agents worker that joins rooms minted by the API
  service (production path), or
- Logs a single info line and exits 0 cleanly when ``VOICE_ENABLED``
  is false (the kill-switch path the deployment plan relies on).

The LiveKit Agents SDK is imported lazily so this module can also be
imported by unit tests without the SDK installed — the tests just
exercise the kill-switch and config-validation paths.
"""

from __future__ import annotations

import logging
import asyncio
import contextlib
import time
from datetime import datetime, timezone
import sys
from typing import Any, AsyncIterator

from ..config import get_settings

logger = logging.getLogger(__name__)

# Turn aggregation tunables (debounce, stall filler, flush timeout) live in
# voice/turns.py next to the TurnManager that uses them.


def run_worker() -> int:
    """Run the voice worker. Returns a process exit code."""
    settings = get_settings()

    if not settings.voice_enabled:
        # Soft kill switch — exits 0 cleanly so docker-compose's
        # restart policy doesn't loop. The plan documents this as the
        # canonical disable path that doesn't require redeploying.
        # Intentionally before persona S3 sync so disabled deployments
        # do not touch the network or rewrite local data files.
        logger.info("voice disabled by env (VOICE_ENABLED=false); exiting cleanly")
        print("voice disabled — worker exiting cleanly")
        return 0

    # Pull persona / simulation data from S3 when enabled, before the
    # worker reads local cast files. Skipped above when voice is off.
    from ..services.persona_sync import ensure_personas_synced

    ensure_personas_synced()

    if not settings.livekit_url:
        logger.error(
            "voice enabled but LIVEKIT_URL is empty; "
            "set it (or VOICE_ENABLED=false) and restart"
        )
        return 2
    if not settings.livekit_api_key or not settings.livekit_api_secret:
        logger.error(
            "voice enabled but LIVEKIT_API_KEY / LIVEKIT_API_SECRET "
            "are not set; cannot join rooms"
        )
        return 2

    try:
        from livekit.agents import (  # lazy
            WorkerOptions,
            cli,
        )
    except ImportError:
        logger.error(
            "livekit-agents not installed; cannot run voice worker. "
            "Install via `uv sync` against the latest pyproject.toml, "
            "or set VOICE_ENABLED=false to disable voice."
        )
        return 2

    import os

    # LiveKit Agents runs a small HTTP status server (used here as the
    # container's readiness/liveness endpoint). It defaults to :8081, but
    # most managed platforms inject ``$PORT`` and point their readiness
    # probe at that same port — so bind to ``$PORT`` when present and fall
    # back to 8081 for local/compose. ``HEALTH_HOST`` lets you pin the bind
    # address if the platform probes a specific interface.
    health_port = int(os.environ.get("PORT") or os.environ.get("HEALTH_PORT") or 8081)
    health_host = os.environ.get("HEALTH_HOST", "0.0.0.0")

    # Cold-start of the job subprocess imports the full voice stack
    # (onnxruntime / CTranslate2 / silero / av), which routinely exceeds
    # the SDK's 10s default on small instances — the framework then kills
    # and respawns the process (the SIGUSR1 / exit -10 churn). Give it more
    # headroom so startup is clean. Override via ``VOICE_INIT_TIMEOUT``.
    init_timeout = float(os.environ.get("VOICE_INIT_TIMEOUT") or 30.0)

    # ``cli.run_app`` is LiveKit Agents' own Click-based CLI; it
    # re-parses ``sys.argv`` and expects one of its subcommands
    # (start/dev/connect/...). Our process was launched as
    # ``python -m careersim_agent.main --serve voice``, so we must
    # replace argv with a LiveKit-compatible invocation or it dies
    # with "No such option '--serve'". ``start`` is the production
    # mode that registers the worker with the SFU and waits for the
    # API to dispatch rooms.
    sys.argv = [sys.argv[0], "start"]
    cli.run_app(  # blocks until SIGINT
        WorkerOptions(
            entrypoint_fnc=_voice_entrypoint,
            host=health_host,
            port=health_port,
            initialize_process_timeout=init_timeout,
        ),
    )
    return 0


async def _resolve_session_metadata(room: Any, key: str = "session_id") -> str | None:
    """Pull the ``session_id`` out of room/participant metadata.

    The API encodes it as JSON when minting the LiveKit join token.
    Because that metadata is attached to the *participant* (LiveKit
    scopes ``AccessToken.metadata`` to the participant, not the room), we
    look there first — falling back to ``room.metadata`` in case a future
    deploy sets room-level metadata via the RoomService API.

    Only the session id travels in metadata (it is visible to every room
    participant); the worker authenticates to the API with the shared
    ``X-Internal-Key`` instead of any user credential.

    Returns ``None`` if neither carries a usable payload (after a short
    grace period waiting for the user participant to connect).
    """
    import asyncio
    import json

    def _parse(raw: str | None) -> str | None:
        raw = (raw or "").strip()
        if not raw:
            return None
        try:
            obj = json.loads(raw)
        except json.JSONDecodeError:
            return None
        if not isinstance(obj, dict):
            return None
        sid = str(obj.get(key) or "")
        return sid or None

    def _scan() -> str | None:
        # Room first (forward-compat), then any remote participant.
        found = _parse(getattr(room, "metadata", None))
        if found:
            return found
        for participant in list(room.remote_participants.values()):
            found = _parse(getattr(participant, "metadata", None))
            if found:
                return found
        return None

    # The user usually joins before the agent is dispatched, but poll for a
    # few seconds to absorb any ordering race without hanging the worker.
    for _ in range(25):
        found = _scan()
        if found:
            return found
        await asyncio.sleep(0.2)
    return None


class _CallAccounting:
    """Duration checkpoints also renew authorization and the worker lease."""

    def __init__(self, api: Any, call_id: str) -> None:
        self.api, self.call_id = api, call_id
        self.started = time.monotonic()
        self.started_at: str | None = None
        self.last_confirmed = self.started
        self.sequence = 0
        self.budget: dict[str, Any] = {}
        self.retry_at = self.started
        self.warned_date: str | None = None

    async def checkpoint(self, ended: bool = False) -> dict[str, Any]:
        sequence = self.sequence
        self.sequence += 1
        # Bound a hung request by the fail-closed deadline, including network time.
        timeout = max(0.01, min(5.0, 25.0 - (time.monotonic() - self.last_confirmed)))
        result = await asyncio.wait_for(self.api.checkpoint_call(
            self.call_id, sequence,
            max(0, int(time.monotonic() - self.started)) if self.started_at is not None else 0,
            ended,
            started_at=self.started_at,
        ), timeout=timeout)
        self.budget = result
        self.last_confirmed = time.monotonic()
        if sequence == 0:
            # No providers/audio run until this authorization returns. Start
            # measuring here so its network delay cannot lead the API's clock.
            self.started = self.last_confirmed
            self.started_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
        self.retry_at = self.last_confirmed
        return result

    async def supervise(self, room_task: asyncio.Task[Any], captions: Any, stop_room: Any = None) -> None:
        """Stop audio work on exhausted/replaced calls or 30s of API failure."""
        try:
            while not room_task.done():
                at = time.monotonic()
                age = at - self.last_confirmed
                if age >= 25:
                    logger.error("call %s: budget unavailable; stopping within 30 seconds", self.call_id)
                    return
                remaining = self.budget.get("remaining_seconds")
                if remaining is not None and remaining <= 60 and self.warned_date != self.budget["usage_date"]:
                    self.warned_date = self.budget["usage_date"]
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(captions.publish_control({
                            "type": "quota_warning", "call_id": self.call_id,
                            "remaining_seconds": remaining, "cap_seconds": self.budget["cap_seconds"],
                        }), timeout=max(0.01, min(5.0, 25.0 - age)))
                    at = time.monotonic()
                    age = at - self.last_confirmed
                    if age >= 25:
                        return
                reset = datetime.fromisoformat(self.budget["reset_at"].replace("Z", "+00:00"))
                reset_in = (reset - datetime.now(timezone.utc)).total_seconds()
                due = min(15.0 - age, reset_in)
                if remaining is not None:
                    due = min(due, float(remaining) - age)
                delay = min(25.0 - age, max(0.01, due, self.retry_at - at))
                done, _ = await asyncio.wait([room_task], timeout=delay)
                if done:
                    await room_task
                    return
                if time.monotonic() - self.last_confirmed >= 25:
                    return
                try:
                    budget = await self.checkpoint()
                except Exception:
                    logger.exception("call %s: budget checkpoint failed", self.call_id)
                    self.retry_at = time.monotonic() + 5.0
                    continue
                remaining = budget.get("remaining_seconds")
                if not budget["continue_call"]:
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(captions.publish_control({
                            "type": "quota_exhausted", "call_id": self.call_id, "cap_seconds": budget["cap_seconds"],
                        }), timeout=0.5)
                    return
        finally:
            if not room_task.done():
                room_task.cancel()
                if stop_room is not None:
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(stop_room(), timeout=5.0)
            # The room coroutine drains pending transcripts in its finally block.
            from .turns import _release_job_cancellation
            _release_job_cancellation()
            with contextlib.suppress(asyncio.CancelledError):
                await room_task


async def _voice_entrypoint(ctx: Any) -> None:
    """Per-room entry point invoked by the LiveKit Agents runtime.

    Each call mints a brand-new :class:`LangGraphAdapter` for the
    room from the wire-format state pulled out of the API. The join
    token's metadata carries the ``session_id`` (set when the API
    mints the token in :file:`api/src/modules/voice`); LiveKit
    attaches it to the user *participant*, so we read it via
    :func:`_resolve_session_metadata`.

    NOTE: this MUST stay a module-level function (not a closure inside
    :func:`run_worker`). LiveKit Agents runs each job in a separate
    process and pickles the entrypoint by qualified name to hand it to
    the worker subprocess; a local closure fails with
    ``Can't pickle local object``.
    """
    from .pipeline import LangGraphAdapter  # local import (depends on agent code)
    from .providers import get_stt_provider, get_tts_provider
    from .state_bridge import APIClient
    from .transcripts import (
        Caption,
        LiveKitCaptionPublisher,
    )

    await ctx.connect()
    room = ctx.room

    # The session ID arrives as JSON metadata minted by the API when it
    # issues the join token. LiveKit's ``AccessToken.metadata`` is
    # *participant*-scoped, so this JSON lands on the user participant's
    # ``.metadata`` — not ``room.metadata``. We read it off the participant
    # (with a room-metadata fallback for forward compatibility), waiting a
    # few seconds for the user to connect if the agent got here first.
    session_id = await _resolve_session_metadata(room)
    if session_id is None:
        logger.warning(
            "room %s: no session metadata on room or participants; "
            "cannot resolve session",
            room.name,
        )
        return

    api = APIClient.from_env()
    try:
        wire_state = await api.fetch_state_for_voice(session_id)
    except Exception:
        logger.exception("failed to fetch state-for-voice; aborting room")
        await api.aclose()
        return

    call_id = await _resolve_session_metadata(room, "call_id")
    if call_id is None:
        logger.error("room %s: no call identity; refusing unaccounted voice work", room.name)
        await api.aclose()
        return
    accounting = _CallAccounting(api, call_id)
    try:
        budget = await accounting.checkpoint()
        if not budget["continue_call"]:
            await api.aclose()
            return
    except Exception:
        logger.exception("failed to fetch voice budget for %s; aborting room", session_id)
        await api.aclose()
        return
    max_duration_sec = budget["remaining_seconds"]
    cap_seconds = budget["cap_seconds"]

    adapter = LangGraphAdapter(wire_state)
    persona = adapter.persona
    captions = LiveKitCaptionPublisher(room)

    # Resolve per-persona voice tunings up-front so the loop
    # below doesn't re-read the persona dict on every turn. The
    # struct is frozen — safe to share across coroutines.
    from .persona_voice import resolve_voice_tuning
    tuning = resolve_voice_tuning(persona)
    logger.info(
        "voice tuning for %s: rate=%dwpm silence=%dms barge_in=%dms fillers=%s",
        persona.get("slug") or "<unknown>",
        tuning.speaking_rate_wpm,
        tuning.silence_threshold_ms,
        tuning.barge_in_tolerance_ms,
        tuning.filler_word_frequency,
    )

    stt = None
    try:
        stt = get_stt_provider(persona, practice_locale=adapter.practice_locale)
        tts = get_tts_provider(persona, practice_locale=adapter.practice_locale)
    except Exception as exc:
        logger.error("provider init failed for %s: %s", session_id, exc)
        # Close anything already constructed so a failed init doesn't
        # leak the API client or a half-initialized STT provider.
        if stt is not None:
            try:
                await stt.aclose()
            except Exception:
                logger.exception("stt cleanup failed after provider init error")
        with contextlib.suppress(Exception):
            await accounting.checkpoint(ended=True)
        await api.aclose()
        return

    # The actual room <-> stt/tts wiring uses livekit-agents'
    # AgentSession and is the substantial part of the worker.
    # We keep that wiring in :func:`_run_room_session` so this
    # entrypoint stays focused on bootstrap + teardown.
    import time

    try:
        room_task = asyncio.create_task(_run_room_session(
            ctx=ctx,
            adapter=adapter,
            stt=stt,
            tts=tts,
            captions=captions,
            api=api,
            session_id=session_id,
            tuning=tuning,
            max_duration_sec=max_duration_sec,
            cap_seconds=cap_seconds,
            budget_managed=True,
        ))
        async def stop_room() -> None:
            from livekit.api import DeleteRoomRequest
            await ctx.api.room.delete_room(DeleteRoomRequest(room=room.name))
        await accounting.supervise(room_task, captions, stop_room)
    finally:
        # Compute aggregate voice signals and let the API persist
        # them alongside the quota debit. We finalize *before*
        # closing providers so any last buffered turn has already
        # been recorded via `adapter.record_voice_turn`.
        voice_analysis: dict[str, Any] | None = None
        try:
            voice_analysis = adapter.finalize_voice_analysis().get("voice")
        except Exception:
            logger.exception(
                "finalize_voice_analysis failed for %s; skipping persistence",
                session_id,
            )

        from .turns import _release_job_cancellation
        _release_job_cancellation()
        try:
            await accounting.checkpoint(ended=True)
        except Exception:
            logger.exception("final voice checkpoint failed for %s", call_id)
        try:
            await api.report_call_end(
                session_id,
                call_id,
                voice_analysis=voice_analysis,
            )
        except Exception:
            logger.exception("voice/end report failed for %s", session_id)

        await stt.aclose()
        await tts.aclose()
        await api.aclose()
        # Issue an opening caption so the web client always sees
        # *something* on the data channel even if the call ended
        # before any utterance was produced.
        await captions.publish(Caption(role="ai", text="", is_final=True))


async def _run_room_session(
    *,
    ctx: object,
    adapter: object,
    stt: object,
    tts: object,
    captions: object,
    api: object,
    session_id: str,
    tuning: object,
    max_duration_sec: float | None = None,
    cap_seconds: float | None = None,
    budget_managed: bool = False,
) -> None:
    """Glue between the LiveKit room and our adapter / providers.

    Kept as a thin wrapper so the heavy lifting (audio routing,
    barge-in detection, frame timing) lives in
    ``livekit-agents`` itself rather than in our codebase. The
    contract:

    * Persona's opening turn is spoken first if
      ``adapter.opening_turn()`` returns non-``None``.
    * Each user utterance: STT -> publish interim captions -> the final
      text is buffered by the ``TurnManager`` (see voice/turns.py) and,
      after a short debounce, the WHOLE buffer is sent as one
      turn via ``api.stream_user_message([texts...])``. Each streamed
      reply bubble (main reply + follow-up bursts) is spoken through
      ``tts.synthesize`` as it arrives. The streaming endpoint persists
      each bubble before forwarding it; `done` saves final evaluation.
    * If a NEW finalised utterance lands during generation, abort the
      stream and re-run with only unsaved utterances. Already-delivered
      replies remain in the transcript. Each user utterance persists as
      its own transcript bubble.
    * On user speech-onset during persona TTS,
      ``adapter.cancel_inflight()`` aborts the in-flight reply and
      ``tts.aclose()`` cancels playback.
    * ``tuning.barge_in_tolerance_ms`` is the minimum sustained user
      audio (in ms) required before the SDK cancels in-flight TTS;
      it maps to silero VAD's ``min_speech_duration_ms`` on the room
      input and is what makes Marcus tolerate throat-clears while
      Chloe reacts to the slightest peep.
    * ``tuning.silence_threshold_ms`` is the watchdog after which
      the persona will *initiate* an inactivity nudge (mirroring the
      chat-side ``inactivityNudgeDelaySec`` knob).
    * ``max_duration_sec`` (when not ``None``) is the hard daily-budget
      cutoff. A watchdog warns the user ~60s out (control event +
      spoken heads-up) and then ends the room when the budget is spent.
      ``cap_seconds`` is the configured daily cap, forwarded to the
      client so its alert copy reflects the real limit.

    Implementation notes:

    * Agent → room audio is an :class:`rtc.AudioSource` published as a
      microphone track; TTS PCM chunks are captured straight into it.
    * Room → agent audio is read via :class:`rtc.AudioStream` (resampled
      to the STT provider's rate) and segmented into utterances by a
      silero VAD. Each utterance is handed to ``stt.transcribe`` — our
      providers buffer-then-transcribe, so VAD segmentation is what gives
      them an utterance boundary.
    * ``tuning.barge_in_tolerance_ms`` maps to the VAD's
      ``min_speech_duration``; when the user starts speaking over the
      persona we cancel the in-flight reply + playback (barge-in).
    * Turn handling runs in its own task so the VAD loop stays responsive
      for barge-in while the persona is talking.
    """
    import asyncio
    import contextlib
    import time

    import livekit.rtc as rtc
    from livekit.agents import vad as vad_module
    from livekit.plugins import silero

    from ..services.eval_service import VoiceTurnMetadata
    from .persona_voice import VoiceTuning
    from .pipeline import LangGraphAdapter
    from .transcripts import Caption
    from .turns import TurnManager, _release_job_cancellation

    assert isinstance(adapter, LangGraphAdapter)
    assert isinstance(tuning, VoiceTuning)

    room = ctx.room  # type: ignore[attr-defined]
    loop = asyncio.get_running_loop()

    # ---- agent -> room audio output ---------------------------------------
    # WebRTC audio sources only accept sample rates that divide into clean
    # 10 ms frames (8k / 16k / 24k / 48k). Piper emits 22050 Hz, which does
    # NOT (220.5 samples per 10 ms), so capturing it directly fails with
    # "InvalidState - failed to capture frame". We therefore publish a 48 kHz
    # source (Opus's native rate) and resample the TTS output into it.
    OUT_RATE = 48000
    tts_rate = tts.output_sample_rate()  # type: ignore[attr-defined]
    source = rtc.AudioSource(OUT_RATE, 1)
    out_track = rtc.LocalAudioTrack.create_audio_track("agent-voice", source)
    await room.local_participant.publish_track(
        out_track,
        rtc.TrackPublishOptions(source=rtc.TrackSource.SOURCE_MICROPHONE),
    )

    # Shared mutable state between the playback and VAD coroutines.
    speak_state: dict[str, Any] = {
        "speaking": False,
        "task": None,        # asyncio.Task | None — current TTS pump
        "ai_audio_sec": 0.0,  # duration of the last AI utterance
        "last_turn_end": None,  # monotonic ts when the last turn finished
        "interrupted": False,
        # Turn-level barge-in latch. Set by ``barge_in`` so the bubble
        # speaker loop stops SPEAKING further follow-up bubbles after the
        # user interrupts; reset at the start of each turn. The reply
        # stream keeps draining to `done` so the API still persists the
        # full reply — unless a new finalised utterance lands, in which
        # case the whole turn is abandoned and re-run (see TurnManager).
        "turn_interrupted": False,
    }
    playback_stopped = False

    async def _pump(text: str) -> None:
        played = 0.0
        # Resample provider PCM up to the 48 kHz source rate when needed.
        # The resampler also re-frames into capturable 10 ms blocks.
        resampler = (
            rtc.AudioResampler(tts_rate, OUT_RATE, num_channels=1)
            if tts_rate != OUT_RATE
            else None
        )

        async def _capture(pcm: bytes) -> None:
            nonlocal played
            samples = len(pcm) // 2  # 16-bit mono
            if samples <= 0:
                return
            in_frame = rtc.AudioFrame(pcm, tts_rate, 1, samples)
            if resampler is None:
                played += samples / float(tts_rate)
                await source.capture_frame(in_frame)
                return
            for out_frame in resampler.push(in_frame):
                played += out_frame.samples_per_channel / float(OUT_RATE)
                await source.capture_frame(out_frame)

        async for chunk in tts.synthesize(text):  # type: ignore[attr-defined]
            if chunk.audio:
                await _capture(chunk.audio)
        if resampler is not None:
            for out_frame in resampler.flush():
                played += out_frame.samples_per_channel / float(OUT_RATE)
                await source.capture_frame(out_frame)
        await source.wait_for_playout()
        speak_state["ai_audio_sec"] = played

    async def speak(text: str) -> None:
        text = (text or "").strip()
        if not text or playback_stopped:
            return
        await captions.publish(Caption(role="ai", text=text, is_final=True))  # type: ignore[attr-defined]
        if playback_stopped:
            return
        speak_state["speaking"] = True
        speak_state["interrupted"] = False
        task = loop.create_task(_pump(text))
        speak_state["task"] = task
        try:
            await task
        except asyncio.CancelledError:
            speak_state["interrupted"] = True
            current = asyncio.current_task()
            if current is not None and current.cancelling():
                # Barge-in cancels only the pump; room/turn cancellation
                # must propagate so an opening cannot start another bubble.
                with contextlib.suppress(Exception):
                    source.clear_queue()
                raise
        except Exception:
            # TTS/synthesis/playback failed for this bubble. Swallow (the
            # turn keeps draining so the transcript still persists and the
            # captions stay correct) but log loudly and tell the client so
            # the call surface can show "voice unavailable" instead of
            # silently miming.
            logger.exception(
                "session %s: TTS playback failed for bubble; "
                "continuing call without audio for this bubble",
                session_id,
            )
            with contextlib.suppress(Exception):
                await captions.publish_control({"type": "tts_error"})  # type: ignore[attr-defined]
        finally:
            speak_state["speaking"] = False
            speak_state["task"] = None
            speak_state["last_turn_end"] = time.monotonic()

    async def barge_in() -> None:
        # Latch the turn so the bubble speaker loop stops queuing further
        # follow-up bubbles; the SSE drain keeps running to persist them.
        logger.info("session %s: user barged in; cancelling playback", session_id)
        speak_state["turn_interrupted"] = True
        await adapter.cancel_inflight()  # type: ignore[attr-defined]
        task = speak_state.get("task")
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task
        with contextlib.suppress(Exception):
            source.clear_queue()
        speak_state["speaking"] = False

    # ---- turn manager: buffer utterances, debounce, abandon & re-run -------
    # The aggregation policy lives in voice/turns.py (unit-testable, no
    # LiveKit): buffer finalised utterances, debounce, send the WHOLE
    # buffer as one turn, stop generation on a new utterance, and remove
    # committed texts as soon as the API delivers the first saved bubble.
    def _record_ai_bubble(bubble: str) -> None:
        adapter.record_voice_turn(  # type: ignore[attr-defined]
            VoiceTurnMetadata(
                role="ai",
                transcript=bubble,
                audio_start_sec=0.0,
                audio_end_sec=speak_state["ai_audio_sec"],
                was_interrupted=speak_state["interrupted"],
            )
        )

    async def _publish_turn_event(kind: str) -> None:
        # Caption-grouping control for the live call surface: `committed`
        # marks the current AI/user caption stacks as belonging to a
        # finished turn; `superseded` stops the current generation while
        # preserving already-shown, durably saved AI bubbles.
        await captions.publish_control(  # type: ignore[attr-defined]
            {"type": f"turn_{kind}"}
        )

    turns = TurnManager(
        session_id=session_id,
        api=api,
        speak=speak,
        on_ai_bubble=_record_ai_bubble,
        speak_state=speak_state,
        on_turn_event=_publish_turn_event,
    )

    # LiveKit cancels the entrypoint 15s after the room drops. This
    # callback runs after that cancel, on a task that is not the
    # cancelled entrypoint, and persists anything the interrupted
    # flush could not.
    async def _flush_tail_on_shutdown(_reason: str = "") -> None:
        _release_job_cancellation()
        await turns.flush()

    add_shutdown_callback = getattr(ctx, "add_shutdown_callback", None)
    if add_shutdown_callback is not None:
        add_shutdown_callback(_flush_tail_on_shutdown)

    # ---- opening turn (persona speaks first, if configured) ----------------
    # In the normal product flow the session — and the persona's opening, if
    # it opens the conversation — is created via the text API *before* the
    # call starts, so the opening is already persisted and shown in the chat.
    # The loaded snapshot still carries `proactive_trigger == "start"` (the
    # graph never clears it on the start path), so running `opening_turn()`
    # here would generate a *second*, different opening that is spoken but
    # never saved to the transcript. We therefore only ever open when the
    # loaded transcript is genuinely empty; otherwise the persona stays
    # silent and waits for the user to speak first.
    existing_messages = adapter.current_state_wire().get("messages") or []  # type: ignore[attr-defined]
    if existing_messages:
        logger.info(
            "session %s: transcript has %d message(s); skipping opening turn",
            session_id,
            len(existing_messages),
        )
    opening = None if existing_messages else await adapter.opening_turn()  # type: ignore[attr-defined]
    if opening is not None and opening.text:
        # Speak each burst bubble separately so the opening has the same
        # natural cadence as a streamed reply (generation is still local
        # /batch here; only playback is per-bubble).
        speak_state["turn_interrupted"] = False
        opening_bubbles = opening.burst_messages or [opening.text]
        for bubble in opening_bubbles:
            bubble = (bubble or "").strip()
            if not bubble:
                continue
            if speak_state["turn_interrupted"]:
                break
            await speak(bubble)
            adapter.record_voice_turn(  # type: ignore[attr-defined]
                VoiceTurnMetadata(
                    role="ai",
                    transcript=bubble,
                    audio_start_sec=0.0,
                    audio_end_sec=speak_state["ai_audio_sec"],
                    was_interrupted=speak_state["interrupted"],
                )
            )
            if speak_state["turn_interrupted"]:
                break
        # The opening isn't a TurnManager turn, so mark it committed here —
        # the first user utterance should start a fresh caption group.
        with contextlib.suppress(Exception):
            await _publish_turn_event("committed")

    # ---- locate the user's (auto-subscribed) microphone track --------------
    user_track = None
    for _ in range(50):  # up to ~10s
        for participant in list(room.remote_participants.values()):
            for pub in list(participant.track_publications.values()):
                trk = getattr(pub, "track", None)
                if trk is not None and trk.kind == rtc.TrackKind.KIND_AUDIO:
                    user_track = trk
                    break
            if user_track is not None:
                break
        if user_track is not None:
            break
        await asyncio.sleep(0.2)

    if user_track is None:
        logger.warning(
            "session %s: no user audio track subscribed; ending room",
            session_id,
        )
        return

    # ---- input pipeline: AudioStream -> silero VAD -> STT -> LangGraph ------
    stt_rate = stt.input_sample_rate()  # type: ignore[attr-defined]
    vad = silero.VAD.load(
        min_speech_duration=max(0.05, tuning.barge_in_tolerance_ms / 1000.0),
        min_silence_duration=0.55,
        sample_rate=16000,
    )
    vad_stream = vad.stream()
    audio_stream = rtc.AudioStream(user_track, sample_rate=stt_rate, num_channels=1)

    done = asyncio.Event()

    def _on_disconnected(*_args: Any) -> None:
        done.set()

    def _on_participant_left(*_args: Any) -> None:
        # End promptly when the human hangs up rather than waiting for the
        # SFU's empty-room departure timeout.
        if not room.remote_participants:
            done.set()

    room.on("disconnected", _on_disconnected)
    room.on("participant_disconnected", _on_participant_left)

    async def _forward_frames() -> None:
        try:
            async for ev in audio_stream:
                vad_stream.push_frame(ev.frame)
        except Exception:
            logger.exception("session %s: audio forward loop crashed", session_id)
        finally:
            done.set()

    async def _transcribe_utterance(frames: list[Any]) -> None:
        """STT one VAD utterance and feed its final text into the buffer."""
        if not frames:
            return

        async def _pcm() -> AsyncIterator[bytes]:
            for f in frames:
                yield bytes(f.data)

        speech_start = time.monotonic()
        prior_end = speak_state.get("last_turn_end")
        finals: list[str] = []
        try:
            async for r in stt.transcribe(_pcm(), language=adapter.practice_locale):  # type: ignore[attr-defined]
                await captions.publish(  # type: ignore[attr-defined]
                    Caption(
                        role="user",
                        text=r.text,
                        is_final=r.is_final,
                        confidence=r.confidence,
                    )
                )
                if r.is_final and r.text.strip():
                    finals.append(r.text.strip())
        except Exception:
            logger.exception("session %s: STT failed", session_id)
            return

        text = " ".join(finals).strip()
        if not text:
            # False start (cough, breath). Re-arm the debounce so any
            # already-buffered utterances still fire — speech onset
            # cancelled the previous timer.
            if turns.pending_texts:
                turns.arm_debounce()
            return

        spoken = sum(
            f.samples_per_channel / float(getattr(f, "sample_rate", stt_rate) or stt_rate)
            for f in frames
        )
        adapter.record_voice_turn(  # type: ignore[attr-defined]
            VoiceTurnMetadata(
                role="human",
                transcript=text,
                audio_start_sec=0.0,
                audio_end_sec=spoken,
                prior_turn_ended_sec=(
                    None if prior_end is None else max(0.0, speech_start - prior_end)
                ),
            )
        )
        # Word count only — user speech content stays out of the logs.
        logger.info(
            "session %s: utterance transcribed (%d words); buffering for turn",
            session_id,
            len(text.split()),
        )
        await turns.on_final_text(text)

    # Utterances are handed to STT through a queue consumed by ONE worker
    # task, so transcripts always enter `pending_texts` in speaking order
    # and no utterance is ever dropped mid-STT (the old superseding model
    # cancelled the whole handler task, losing text still being
    # transcribed).
    utterance_queue: "asyncio.Queue[list[Any] | None]" = asyncio.Queue()

    async def _stt_worker() -> None:
        while True:
            frames = await utterance_queue.get()
            if frames is None:
                return
            try:
                await _transcribe_utterance(frames)
            except Exception:
                logger.exception(
                    "session %s: utterance handling failed", session_id
                )

    async def _consume_vad() -> None:
        try:
            async for ev in vad_stream:
                if ev.type == vad_module.VADEventType.START_OF_SPEECH:
                    if speak_state["speaking"]:
                        await barge_in()
                    # The user is talking again — hold the pending turn
                    # until their new utterance is finalised. `on_final_text`
                    # (or the empty-STT path) re-arms the timer.
                    turns.hold_debounce()
                elif ev.type == vad_module.VADEventType.END_OF_SPEECH:
                    utterance_queue.put_nowait(list(ev.frames))
        except Exception:
            logger.exception("session %s: VAD consume loop crashed", session_id)
        finally:
            done.set()

    async def _budget_watchdog(cap: float) -> None:
        """Hard daily-budget cutoff: warn ~60s out, then end the room.

        Reuses the same ``done`` event the disconnect/VAD paths use, so
        the existing teardown (and the authoritative ``report_call_end``
        in the entrypoint's ``finally``) runs unchanged.
        """
        cap_total = int(cap_seconds) if cap_seconds else None
        try:
            warn_at = max(0.0, cap - 60.0)
            await asyncio.sleep(warn_at)
            await captions.publish_control(  # type: ignore[attr-defined]
                {
                    "type": "quota_warning",
                    "remaining_seconds": max(0, int(round(cap - warn_at))),
                    "cap_seconds": cap_total,
                }
            )
            # A short spoken heads-up, but only if we're not mid-utterance
            # so we don't clobber an in-flight reply.
            if not speak_state["speaking"]:
                with contextlib.suppress(Exception):
                    await speak(
                        "Heads up — you have about a minute of voice time "
                        "left for today."
                    )
            await asyncio.sleep(max(0.0, cap - warn_at))
            await captions.publish_control(  # type: ignore[attr-defined]
                {"type": "quota_exhausted", "cap_seconds": cap_total}
            )
            # Give the client a beat to render the alert before teardown.
            await asyncio.sleep(1.5)
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("session %s: budget watchdog crashed", session_id)
        finally:
            done.set()

    forward_task = loop.create_task(_forward_frames())
    consume_task = loop.create_task(_consume_vad())
    stt_task = loop.create_task(_stt_worker())
    watchdog_task = (
        loop.create_task(_budget_watchdog(max_duration_sec))
        if max_duration_sec is not None and not budget_managed
        else None
    )
    try:
        await done.wait()
    finally:
        # Persistence may drain for a minute after authorization ends, but
        # audio must stop immediately even when deleting the SFU room fails.
        playback_stopped = True
        speak_state["turn_interrupted"] = True
        playback_task = speak_state.get("task")
        if playback_task is not None and not playback_task.done():
            playback_task.cancel()
        with contextlib.suppress(Exception):
            source.clear_queue()
        # A room-disconnect cancel is already pending here. Clear it
        # before the STT drain and flush awaits, or they raise
        # immediately and the tail of the call is never written.
        _release_job_cancellation()
        for task in (forward_task, consume_task, watchdog_task):
            if task is not None and not task.done():
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task

        # Let the STT worker finish transcribing any queued utterance so a
        # brief final remark still enters the pending buffer (bounded — a
        # hung STT provider must not wedge shutdown).
        utterance_queue.put_nowait(None)
        if not stt_task.done():
            try:
                await asyncio.wait_for(stt_task, timeout=10.0)
            except (asyncio.TimeoutError, Exception):
                stt_task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await stt_task

        # Flush the persistence path before closing shared resources: an
        # in-flight turn drains to its `done`, and any still-uncommitted
        # utterances get ONE final (unspoken) turn so nothing the user said
        # is lost from the transcript.
        await turns.flush()

        with contextlib.suppress(Exception):
            await vad_stream.aclose()
        with contextlib.suppress(Exception):
            await audio_stream.aclose()
        with contextlib.suppress(Exception):
            await source.aclose()


def main() -> None:
    """CLI entry point — used by ``--serve voice`` in main.py."""
    code = run_worker()
    sys.exit(code)


if __name__ == "__main__":  # pragma: no cover
    main()

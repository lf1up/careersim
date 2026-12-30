"""Prefetch the default Piper + faster-whisper models.

Run during the agent-voice Docker image build so the first
``docker compose up`` produces a fully working voice stack without
waiting on first-utterance model downloads.

Idempotent: re-runs are no-ops once the cache is warm. Safe to run on
the host too (the model paths default to the values matching the
container layout, but can be overridden via env).

Skips gracefully when the relevant SDKs aren't installed — useful for
local development where the `voice` extra hasn't been pulled in. The
build-time invocation in agent/Dockerfile does install the extra, so
this only no-ops when invoked outside that flow.
"""

from __future__ import annotations

import logging
import re
import sys
import urllib.request
from pathlib import Path

from careersim_agent.config import get_settings

logger = logging.getLogger(__name__)


PIPER_VOICES = (
    # Every Piper voice referenced by `agent/data/personas.json`
    # (`voice.providers.piper_local.voiceModel`) plus the global
    # default. The worker loads a persona's pinned voice on call start,
    # so a model that's missing here crashes the *entire* job (TTS init
    # happens before the mic pipeline is wired up) — taking STT and the
    # transcript down with it. Keep this in sync with personas.json.
    # See https://github.com/rhasspy/piper/blob/master/VOICES.md
    "en_US-libritts_r-medium",  # global default (VOICE_PIPER_DEFAULT_VOICE)
    "en_US-amy-medium",
    "en_US-joe-medium",
    "en_US-hfc_male-medium",
    "en_US-kathleen-low",
    "en_US-ryan-high",
)

def _prefetch_piper(model_dir: Path, voices: tuple[str, ...]) -> None:
    model_dir.mkdir(parents=True, exist_ok=True)
    base = "https://huggingface.co/rhasspy/piper-voices/resolve/main"

    for voice_id in voices:
        # Voice files are split as "lang/locale/voice/quality"
        # (e.g. en/en_US/libritts_r/medium). Resolve programmatically
        # to keep this script tolerant of new voices.
        voice = re.fullmatch(r"([a-z]{2,3})_([A-Z]{2})-([\w-]+)-(x_low|low|medium|high)", voice_id)
        if not voice:
            logger.info("skipping non-catalog Piper voice %s", voice_id)
            continue
        language, region, slug, quality = voice.groups()
        url_prefix = f"{base}/{language}/{language}_{region}/{slug}/{quality}"

        for suffix in (".onnx", ".onnx.json"):
            target = model_dir / f"{voice_id}{suffix}"
            if target.exists():
                logger.info("piper voice %s%s already present", voice_id, suffix)
                continue
            url = f"{url_prefix}/{voice_id}{suffix}"
            logger.info("downloading %s -> %s", url, target)
            # Download to a sibling temp file and atomically promote it on
            # success so a mid-download failure never leaves a partial file
            # that the `target.exists()` check above would mistake for a
            # complete model.
            tmp_path = target.with_name(f"{target.name}.tmp")
            try:
                urllib.request.urlretrieve(url, tmp_path)
                tmp_path.replace(target)
            except Exception as exc:
                tmp_path.unlink(missing_ok=True)
                logger.warning("piper prefetch failed for %s: %s", url, exc)


def _prefetch_whisper(model: str) -> None:
    try:
        from faster_whisper import WhisperModel  # noqa: F401
    except ImportError:
        logger.info("faster-whisper not installed; skipping whisper prefetch")
        return

    # Loading the model triggers HuggingFace's snapshot_download into
    # the user's HF cache (`~/.cache/huggingface`). The model is then
    # held in memory for the duration of this script — fine for a
    # build-time invocation, since the process exits immediately
    # after. The agent-voice container reuses the same cache via the
    # `whisper_models` named volume.
    from faster_whisper import WhisperModel

    logger.info("warming faster-whisper model=%s", model)
    try:
        WhisperModel(model, device="cpu", compute_type="int8")
    except Exception as exc:  # pragma: no cover
        logger.warning("whisper prefetch failed: %s", exc)


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(message)s")

    settings = get_settings()
    voices = tuple(dict.fromkeys((*PIPER_VOICES, *settings.voice_piper_locale_voices.values())))
    _prefetch_piper(Path(settings.voice_piper_model_dir), voices)
    for model in dict.fromkeys((settings.voice_whisper_model, settings.voice_whisper_multilingual_model)):
        _prefetch_whisper(model)
    return 0


if __name__ == "__main__":
    sys.exit(main())

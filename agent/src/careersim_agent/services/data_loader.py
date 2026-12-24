"""Load personas and simulations from JSON configuration files.

Supports auto-reload when files change (based on modification time).
"""

import json
import logging
import re
from copy import deepcopy
from functools import lru_cache
from pathlib import Path
from typing import TypedDict, Optional

from ..locales import PracticeLocale

logger = logging.getLogger(__name__)


class ConversationStyle(TypedDict, total=False):
    """Persona conversation style configuration."""
    tone: str
    formality: str
    pace: str
    emotionalRange: list[str]
    commonPhrases: list[str]
    startsConversation: bool | str  # bool or "sometimes"
    inactivityNudgeDelaySec: dict[str, int]
    inactivityNudges: dict[str, int]
    burstiness: dict[str, int]
    typingSpeedWpm: int  # Used for client-side pacing/indicators
    openingStyle: str
    nudgeStyle: str


class VoiceProviderConfig(TypedDict, total=False):
    """Free-form per-TTS-provider settings.

    Different providers consume different keys (Piper wants
    ``voiceModel``, OpenAI wants ``voice`` + ``speed``, ElevenLabs wants
    ``voiceId`` + ``stability`` + ``styleExaggeration``); we keep it
    open so adding a provider doesn't require a schema bump.
    """
    voiceModel: str        # piper_local
    voice: str             # openai_tts
    speed: float           # openai_tts
    voiceId: str           # elevenlabs
    stability: float       # elevenlabs
    styleExaggeration: float  # elevenlabs


class VoiceConfig(TypedDict, total=False):
    """Per-persona voice-mode configuration.

    Optional — personas without this block are not eligible for voice
    sessions. The shape is provider-agnostic: every supported TTS
    backend gets its own entry under ``providers`` so swapping the
    runtime provider doesn't change which persona the user is talking
    to. See PERSONAS.md / agent/data/personas.json for examples.
    """
    speakingRateWpm: int
    silenceThresholdMs: int
    bargeInToleranceMs: int
    fillerWordFrequency: str  # "low" | "medium" | "high"
    providers: dict[str, VoiceProviderConfig]
    providerOverride: Optional[str]


class Persona(TypedDict, total=False):
    """Persona definition."""
    slug: str
    name: str
    role: str
    category: str  # JOB_SEEKING, WORKPLACE_COMMUNICATION, LEADERSHIP
    personality: str
    primaryGoal: str
    hiddenMotivation: str
    difficultyLevel: int
    conversationStyle: ConversationStyle
    voice: VoiceConfig  # Optional; presence gates voice-session eligibility


class EvaluationConfig(TypedDict, total=False):
    """Goal evaluation configuration."""
    behaviorThreshold: float
    successThreshold: float
    strongEvidenceScore: float
    minEvidenceCount: int
    minStrongEvidenceCount: int


class ConversationGoal(TypedDict, total=False):
    """Conversation goal definition."""
    goalNumber: int
    title: str
    description: str
    keyBehaviors: list[str]
    successIndicators: list[str]
    isOptional: bool
    evaluationConfig: EvaluationConfig


class SuccessCriteria(TypedDict, total=False):
    """Simulation success criteria by category."""
    communication: list[str]
    problemSolving: list[str]
    emotional: list[str]


class Participant(TypedDict, total=False):
    actorId: str
    personaSlug: str
    objective: str
    privateKnowledge: str


class Simulation(TypedDict, total=False):
    """Simulation definition."""
    slug: str
    hidden: bool  # Omit from the public catalogue list. Direct slug access still works.
    title: str
    description: str
    scenario: str
    objectives: list[str]
    personaSlug: str
    participants: list[Participant]
    estimatedDurationMinutes: int
    difficulty: int
    conversationGoals: list[ConversationGoal]
    # New fields
    skillsToLearn: list[str]  # Skills being practiced in this simulation
    tags: list[str]  # Tags for categorization/search
    successCriteria: SuccessCriteria  # High-level success criteria


class SimulationSummary(TypedDict, total=False):
    """Summary of a simulation for listing."""
    slug: str
    title: str
    description: str
    participants: list[dict[str, str]]
    personaName: str
    personaSlug: str
    difficulty: int
    goalCount: int
    skillsToLearn: list[str]
    tags: list[str]


class PersonaSummary(TypedDict, total=False):
    """Public-safe summary of a persona for listing.

    Deliberately excludes fields that drive the roleplay from behind the scenes
    (``personality``, ``primaryGoal``, ``hiddenMotivation``, ``conversationStyle``)
    so they cannot leak through the HTTP API.
    """
    slug: str
    name: str
    role: str
    category: str
    difficultyLevel: int


# Cache for loaded data with modification tracking
_personas_cache: Optional[list[Persona]] = None
_personas_mtime: Optional[float] = None
_simulations_cache: Optional[list[Simulation]] = None
_simulations_mtime: Optional[float] = None

# Auto-reload flag (can be disabled for production)
_auto_reload_enabled: bool = True


def enable_auto_reload(enabled: bool = True) -> None:
    """Enable or disable auto-reload of data files.
    
    When enabled, files are checked for modifications on each access.
    When disabled, files are cached and only reloaded explicitly.
    
    Args:
        enabled: Whether to enable auto-reload
    """
    global _auto_reload_enabled
    _auto_reload_enabled = enabled
    logger.info(f"Auto-reload {'enabled' if enabled else 'disabled'}")


def get_data_dir() -> Path:
    """Return the on-disk data directory (`personas.json`, avatars, docs).

    Resolution order:
      1. Package-relative ``agent/data`` (normal install / Docker layout)
      2. ``./data`` under the process cwd (handy for tests / odd layouts)
    """
    # Look for data dir relative to this file's package
    package_dir = Path(__file__).parent.parent.parent.parent
    data_dir = package_dir / "data"
    if data_dir.exists():
        return data_dir

    # Fallback to current working directory
    cwd_data = Path.cwd() / "data"
    if cwd_data.exists():
        return cwd_data

    raise FileNotFoundError(
        f"Data directory not found. Checked: {data_dir}, {cwd_data}"
    )


# Back-compat alias for internal callers / older imports.
_get_data_dir = get_data_dir


def _check_file_changed(filepath: Path, cached_mtime: Optional[float]) -> bool:
    """Check if a file has been modified since it was cached.
    
    Args:
        filepath: Path to the file
        cached_mtime: The cached modification time, or None if not cached
        
    Returns:
        True if the file has changed or wasn't cached
    """
    if cached_mtime is None:
        return True
    
    try:
        current_mtime = filepath.stat().st_mtime
        return current_mtime != cached_mtime
    except OSError:
        return True


def _load_personas() -> list[Persona]:
    """Load all personas from JSON file.
    
    Auto-reloads if the file has been modified since last load.
    """
    global _personas_cache, _personas_mtime
    
    data_dir = _get_data_dir()
    personas_file = data_dir / "personas.json"
    
    # Check if we need to reload
    if _auto_reload_enabled and _check_file_changed(personas_file, _personas_mtime):
        if _personas_cache is not None:
            logger.info(f"Reloading personas.json (file changed)")
        _personas_cache = None
    
    if _personas_cache is not None:
        return _personas_cache
    
    with open(personas_file, "r", encoding="utf-8") as f:
        _personas_cache = json.load(f)
    
    _personas_mtime = personas_file.stat().st_mtime
    logger.debug(f"Loaded {len(_personas_cache)} personas from {personas_file}")
    
    return _personas_cache


def _load_simulations() -> list[Simulation]:
    """Load all simulations from JSON file.
    
    Auto-reloads if the file has been modified since last load.
    """
    global _simulations_cache, _simulations_mtime
    
    data_dir = _get_data_dir()
    simulations_file = data_dir / "simulations.json"
    
    # Check if we need to reload
    if _auto_reload_enabled and _check_file_changed(simulations_file, _simulations_mtime):
        if _simulations_cache is not None:
            logger.info(f"Reloading simulations.json (file changed)")
        _simulations_cache = None
    
    if _simulations_cache is not None:
        return _simulations_cache
    
    with open(simulations_file, "r", encoding="utf-8") as f:
        _simulations_cache = json.load(f)
    
    _simulations_mtime = simulations_file.stat().st_mtime
    logger.debug(f"Loaded {len(_simulations_cache)} simulations from {simulations_file}")
    
    return _simulations_cache


def load_persona(slug: str) -> Persona:
    """Load a persona by slug.
    
    Args:
        slug: The persona's unique identifier
        
    Returns:
        The persona definition
        
    Raises:
        ValueError: If persona not found
    """
    personas = _load_personas()
    for persona in personas:
        if persona["slug"] == slug:
            return persona
    
    available = [p["slug"] for p in personas]
    raise ValueError(f"Persona '{slug}' not found. Available: {available}")


@lru_cache(maxsize=1)
def _load_catalog_translation(path: Path, _mtime: float | None) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def _russian_catalog() -> dict:
    path = get_data_dir() / "locales" / "ru.json"
    return _load_catalog_translation(path, path.stat().st_mtime if _auto_reload_enabled else None)


def _localized_persona(persona: Persona, locale: PracticeLocale) -> Persona:
    if locale == "en":
        return persona
    role = _russian_catalog()["personas"].get(persona["slug"])
    return {**persona, "role": role} if role else persona


def _localized_simulation(simulation: Simulation, locale: PracticeLocale) -> Simulation:
    if locale == "en":
        return simulation
    translation = _russian_catalog()["simulations"].get(simulation["slug"])
    if not translation:
        return simulation
    text = {key: value for key, value in translation.items() if key != "conversationGoals"}
    goals = [
        {**goal, **translation["conversationGoals"].get(str(goal["goalNumber"]), {})}
        for goal in simulation.get("conversationGoals", [])
    ]
    return {**simulation, **text, "conversationGoals": goals}


def load_participants(simulation: dict, locale: PracticeLocale = "en") -> dict:
    """Resolve private character instances; old personaSlug simulations stay unchanged."""
    if "participants" not in simulation:
        return {}
    participants = simulation["participants"]
    if not isinstance(participants, list) or not 2 <= len(participants) <= 8:
        raise ValueError("participants must contain 2 to 8 characters")
    characters = {}
    for participant in participants:
        if not isinstance(participant, dict):
            raise ValueError("Invalid participant")
        actor = participant.get("actorId")
        if (not isinstance(actor, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", actor)
                or actor in {"user", "director", "__proto__", "constructor", "prototype"} or actor in characters):
            raise ValueError("participant actorId must be unique and non-reserved")
        slug = participant.get("personaSlug")
        if not isinstance(slug, str) or not slug:
            raise ValueError("participant personaSlug is required")
        for key in ("objective", "privateKnowledge"):
            if key in participant and not isinstance(participant[key], str):
                raise ValueError(f"participant {key} must be text")
        characters[actor] = {
            "persona": deepcopy(_localized_persona(load_persona(slug), locale)),
            "objective": participant.get("objective", ""),
            "privateKnowledge": participant.get("privateKnowledge", ""),
            "last_message": None,
        }
    return characters


def public_participants(characters: dict) -> list[dict[str, str]]:
    """Only identity and portrait metadata may leave the private cast state."""
    return [{"actor_id": actor, "name": c["persona"]["name"],
             "persona_slug": c["persona"]["slug"], "role": c["persona"].get("role", "")}
            for actor, c in characters.items()]


def primary_persona_slug(simulation: dict) -> str:
    if "participants" in simulation:
        characters = load_participants(simulation)
        return next(iter(characters.values()))["persona"]["slug"]
    return simulation["personaSlug"]


def load_simulation(slug: str, locale: PracticeLocale = "en") -> tuple[Simulation, Persona]:
    """Load a simulation by slug with its associated persona.
    
    Args:
        slug: The simulation's unique identifier
        
    Returns:
        Tuple of (simulation, persona)
        
    Raises:
        ValueError: If simulation or persona not found
    """
    simulations = _load_simulations()
    for sim in simulations:
        if sim["slug"] == slug:
            persona = load_persona(primary_persona_slug(sim))
            return _localized_simulation(sim, locale), _localized_persona(persona, locale)
    
    available = [s["slug"] for s in simulations]
    raise ValueError(f"Simulation '{slug}' not found. Available: {available}")


def list_simulations(locale: PracticeLocale = "en") -> list[SimulationSummary]:
    """List all available simulations with summary info.
    
    Returns:
        List of simulation summaries
    """
    simulations = _load_simulations()
    personas = {p["slug"]: p for p in _load_personas()}
    
    summaries = []
    for sim in simulations:
        if sim.get("hidden") is True:
            continue
        sim = _localized_simulation(sim, locale)
        persona_slug = primary_persona_slug(sim)
        persona = personas.get(persona_slug)
        cast = load_participants(sim, locale)
        persona_name = " & ".join(c["persona"]["name"] for c in cast.values()) if cast else persona["name"] if persona else "Unknown"
        
        summary: SimulationSummary = {
            "slug": sim["slug"],
            "title": sim["title"],
            "description": sim["description"],
            "participants": public_participants(cast),
            "personaName": persona_name,
            "personaSlug": persona_slug,
            "difficulty": sim["difficulty"],
            "goalCount": len(sim.get("conversationGoals", [])),
        }
        
        # Include new fields if present
        if sim.get("skillsToLearn"):
            summary["skillsToLearn"] = sim["skillsToLearn"]
        if sim.get("tags"):
            summary["tags"] = sim["tags"]
        
        summaries.append(summary)
    
    return summaries


def list_personas() -> list[PersonaSummary]:
    """List all personas with non-sensitive summary info.

    Strips internal fields (``personality``, ``primaryGoal``,
    ``hiddenMotivation``, ``conversationStyle``) that power the agent's
    roleplay and should never leak to HTTP clients.
    """
    personas = _load_personas()

    summaries: list[PersonaSummary] = []
    for p in personas:
        summary: PersonaSummary = {
            "slug": p["slug"],
            "name": p["name"],
            "role": p["role"],
            "category": p["category"],
            "difficultyLevel": p["difficultyLevel"],
        }
        summaries.append(summary)

    return summaries


def get_persona_avatar_path(slug: str) -> Optional[Path]:
    """Return the absolute avatar path for a persona slug, if it exists."""
    data_dir = _get_data_dir()
    candidate = data_dir / "avatars" / f"{slug}.png"
    return candidate if candidate.is_file() else None


def reload_data() -> None:
    """Force reload of data from JSON files.
    
    Useful during development when modifying JSON files.
    Note: With auto-reload enabled, this is usually not needed
    as files are automatically reloaded when modified.
    """
    global _personas_cache, _simulations_cache, _personas_mtime, _simulations_mtime
    _personas_cache = None
    _simulations_cache = None
    _personas_mtime = None
    _simulations_mtime = None
    logger.info("Data cache cleared, files will be reloaded on next access")

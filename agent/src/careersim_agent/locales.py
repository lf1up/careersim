from typing import Literal

PracticeLocale = Literal["en", "ru"]


def dialogue_language(locale: object) -> str:
    if locale == "ru":
        return "\n\nSpeak natural Russian in this roleplay, even if the trainee uses another language. Keep names and technical terms where appropriate."
    if locale == "en":
        return "\n\nSpeak natural English in this roleplay, even if the trainee uses another language."
    return ""


def debrief_language(locale: object) -> str:
    if locale == "ru":
        return "\n\nWrite all trainee-facing coaching and labels in Russian. Preserve the schema, machine-readable keys, scores, and any verbatim transcript quotes."
    if locale == "en":
        return "\n\nWrite trainee-facing coaching in English. Preserve the schema, scores, and any verbatim transcript quotes."
    return ""

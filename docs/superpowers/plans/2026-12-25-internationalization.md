# CareerSIM Internationalization Implementation Plan

> **For agentic workers:** Use Superpowers Executing Plans or Subagent-Driven Development to implement the approved plan task by task. Steps use checkboxes for tracking.

**Goal** — Let trainees opt into Russian, German, Spanish, French, or Hindi for the site and practice, from the first landing visit through the session debrief.

**Architecture** — Serve localized pages at language-prefixed URLs through the existing Astro and Next.js deployments. Carry a separately chosen practice locale through Fastify into the agent's persisted session snapshot. Track release readiness for page translations, text practice, and voice so each advertised capability is available.

**Tech stack** — Astro, Next.js App Router, React, Fastify and Zod, PostgreSQL JSONB, Python and LangGraph, LiveKit, and Ghost. Use explicit Astro routes and the existing Next.js proxy with a locale layout, route helpers, and locale-scoped messages.

**Design basis** — [Internationalization research and proposed design](../../INTERNATIONALIZATION.md). Hindi is confirmed. Russian is the pilot and is reviewed locally before the remaining languages.

## Global constraints

- Keep the existing English URLs, simulation and persona slugs, goal IDs, assessment keys, and stored transcript content. New locale fields are optional for existing API clients.
- An explicit URL controls the site language for that request. Browser preferences may suggest a language. Only an explicit user action changes the page language.
- Store a selected site language and any suggestion dismissal on the current browser. Follow localized links across Astro and Next.js under the same site origin.
- Set the practice locale once at creation. Default to the current site language in the new-session UI and English for requests or old snapshots without the field. A supported practice language can be selected independently of the site language.
- Preserve current group-scene text support, voice eligibility rules, and provider parameter contracts. Use locale availability to decide which localized capabilities the app offers.
- Review the Russian translations locally before public release. Review Hindi with fluent readers when its implementation starts.

## Review focus

- **A Russian browser opens an English deep link** — The page stays in English. Choosing Russian opens the matching path with its supported query and fragment. Dismissal persists. Task 1.
- **Generated plugin routes move with the layout** — Test public and signed-in plugin routes, script cleanup, and the existing robots exclusions in the localized layout. Task 1.
- **A trainee resumes practice from a different site locale** — The practice locale survives state reload, streamed replies, proactive messages, and debrief cache hits. Tasks 2 and 3.
- **A translated page or article is missing** — Its URL is absent from the sitemap and language alternates. The selector exposes an explicit English link where applicable. Task 4.
- **A voice worker gets a locale its configured providers cannot serve** — Text practice remains available and the call entry point returns the same localized availability decision shown by the UI. Task 5.

## Task 1 — Prove locale routing and the opt-in selector on preview

**Files** — `landing/astro.config.mjs`, `landing/src/pages/index.astro`, `landing/src/components/LandingFooter.astro`, a localized Astro home route, `web/src/proxy.ts`, `web/src/lib/landing-proxy.ts`, a new `web/src/app/[locale]/layout.tsx`, `web/src/components/layout/Navbar.tsx`, `web/scripts/plugins.mjs`, and `web/src/extensions/types.ts`. Extend `web/src/lib/landing-proxy.test.ts`, `web/src/app/crawl.test.ts`, and the demo plugin build fixture in `api/tests/fixtures/plugin-src/demo`.

**Contract** — The pilot serves `en | ru`. The release target is `en | ru | de | es | fr | hi`. Use `localizedPath(path: string, locale: SiteLocale): string` for internal page links and a validated locale parser for incoming paths. Publish only paths whose content exists in the selected locale. Apply this contract consistently in the separately built services and check the lists against each other in verification.

- [ ] Extend proxy coverage for `/ru` and `/ru/business`, plain English routes, `/ru/simulations/example`, unknown prefixes, asset URLs, and `/api/contact`. Assert only existing localized marketing pages forward to Astro. Verify GET and HEAD behavior and both configured and absent `LANDING_ORIGIN`.
- [ ] Prove locale routing on an English and Russian preview. Split the existing proxy into the Astro branch and the Next.js UI path branch. Use an unprefixed English URL, `[locale]`-scoped document language, and disabled automatic locale detection. Keep route handlers, discovery endpoints, and static assets on their existing public paths. Generate matching Astro and Next.js page links.
- [ ] Update plugin generation, pruning, and uninstall targets to follow the public and signed-in layouts under `[locale]`. Verify the demo public page and signed-in page stay reachable and inherit the expected layouts. Reserve the locale prefixes against plugin ID collisions.
- [ ] Add the desktop and mobile language controls using native language names. Store the explicit choice and the dismissed suggested locale on the browser. Cover sibling-page switching, fragments, query parameters, a disabled browser store, keyboard operation, and visits with `ru-RU` and an unsupported language. For existing navigation links, use the selected page's locale when building the target.
- [ ] Verify with landing's `pnpm check` and `pnpm build`, web's `pnpm test`, `pnpm typecheck` and `pnpm build`, and a preview smoke test through the apex proxy. Check server-rendered `lang` in page source and run both plugin build modes before proceeding.

## Task 2 — Carry the language through the Russian catalog and first text turn

**Files** — `agent/data/simulations.json` and `agent/data/personas.json` as the canonical source data, locale-keyed content alongside them, `agent/src/careersim_agent/services/data_loader.py`, `api/src/modules/simulations/simulations.route.ts`, `api/src/agent/client.ts`, `api/src/agent/types.ts`, `api/src/extensions/sdk.ts`, `api/src/modules/sessions/sessions.schema.ts`, `api/src/modules/sessions/sessions.route.ts`, `api/src/modules/sessions/sessions.service.ts`, `web/src/lib/public-api.ts`, and `web/src/lib/api.ts`. Update the simulation detail client and session-start UI.

**Contracts** — `GET /simulations?locale=ru` and `GET /simulations/:slug?locale=ru` select the public content language. `POST /sessions` accepts optional `practice_locale`. The agent init request and session snapshot carry `practice_locale`; session detail exposes the resolved value. API-supplied unsupported values receive a validation error. An existing request or snapshot with no field resolves to `en`.

- [ ] Extend `api/tests/simulations.test.ts`, `api/tests/agent-client.test.ts`, `api/tests/sessions.statelessness.test.ts`, and `agent/tests/test_data_consistency.py`. Cover distinct English and Russian catalog responses for the same slug, stable goal numbers, invalid locale rejection, and legacy English default behavior.
- [ ] Add the localized catalog projection. Use locale in public fetch URLs so each locale has a distinct API cache entry. Keep score keys, user-authored text, and private persona fields out of the translation projection for public responses. Use the catalog's localized title wherever it labels the matching locale's page.
- [ ] Add the practice selector to the start control. Send the chosen locale into Fastify and into the agent before any opening turn. Pass the locale as an optional field to extension providers and populate the state before host-generated opening turns. Preserve existing provider state fields and deal with provider-authored openers through the provider localization contract.
- [ ] Use the locale in the single-persona opener and ordinary reply prompts. Persist it in the existing snapshot. Test that an English UI can start Russian practice and a Russian UI can start English practice. A seed session with no locale still opens and responds.
- [ ] Verify with `pnpm test` in API and web and `uv run pytest tests/test_api.py tests/test_data_consistency.py tests/test_conversation_service.py` in agent. On preview, browse a Russian scenario, create a session, and see both a Russian opener and Russian response.

## Task 3 — Finish the Russian text-practice journey and wire auth

**Files** — `agent/src/careersim_agent/graph/nodes/{conversation,proactive,scene,evaluation,retrieval}.py`, `agent/src/careersim_agent/prompts/templates.py`, `agent/src/careersim_agent/services/eval_service.py`, `api/src/modules/auth/auth.{route,schema,templates}.ts`, the web auth components, the localized session and report routes, and `web/src/components/reports/SessionReportView.tsx`.

**Contract** — Model-facing instructions derive the reply and debrief language from the validated session state. Reports retain their existing structured keys, values, scores, and transcript indexes. Auth requests can carry a validated site locale for transactional email copy and page destinations. Site navigation uses the current page locale and the existing safe return-target validation.

- [ ] Extend existing proactive, group-scene, stream, auth, and debrief tests. Cover a Russian inactivity nudge and follow-up, every speaker in a Russian group scene, an older snapshot without a locale, and a report cache hit after switching the UI to English. Check report labels and prose independently.
- [ ] Use the locale in all trainee-facing generation and fallback paths. Review whether localized messages retrieve the intended English reference material before deciding whether to translate or adapt retrieval inputs. Use paired English and Russian sample conversations to review scoring and search relevance with fluent reviewers.
- [ ] Localize auth, practice controls, validation errors, emails, session history, and debrief controls for the preview journey. Pass the locale through sign-up, login, magic-link, and password-reset navigation. Preserve validated return targets such as the originally selected simulation.
- [ ] Verify existing API and agent suites, then exercise the signed-out Russian landing, registration, simulation start, resume after a process restart, follow-up, and debrief. Confirm the Russian report prose persists when the site switches to English.

## Task 4 — Expand to all site languages and complete publishing coverage

**Files** — remaining Astro marketing and legal pages, Next.js page and component catalogs, existing stylesheets `landing/src/styles/fonts.css` and `web/src/styles/fonts.css`, `web/src/lib/{seo,crawl-pages,ghost,billing}.ts`, `web/src/app/{robots,sitemap}.ts`, `web/src/app/api/revalidate/route.ts`, billing and contact components, and the catalog translations from Task 2.

**Contract** — Generate reciprocal `hreflang` alternates and self-canonical URLs from published page equivalents. Use English as `x-default`. Show localized date, number, price, and plural formatting. A locale-specific price format uses the transaction currency supplied by billing. Ghost variants relate to each other through a shared editorial identifier and have an explicit locale.

- [ ] Translate the complete pilot site and catalog, then add German, Spanish, French, and Hindi. Cover landing, business, legal, contact, login and account, pricing and billing, dashboard, session history, analytics, practice, and reports. Review accessibility labels, email content, visible error paths, and copy embedded in marketing imagery. Use fluent editorial review before publishing a locale.
- [ ] Add Cyrillic font subsets and a Devanagari font with appropriate line height. Validate desktop and mobile at common widths. Exercise Russian plural forms and both Hindi and German text in real rendered layouts.
- [ ] Add Ghost variants and group translated posts by shared editorial identifier. Have publish, edit, and rename invalidate the relevant localized listing, article, and sitemap. When an alternate is missing, provide a labeled English article link and exclude the missing variant from localized search markup.
- [ ] Localize hosted checkout handoff and final app return. Verify supported provider language parameters, preserve existing endpoints for transaction processing, and show the expected host language when a locale falls back. For Freemius, check French, German, and Spanish, plus Russian and Hindi fallback behavior.
- [ ] Extend `web/src/app/crawl.test.ts`, existing auth and billing tests, and the Astro footer check for supported locales. Verify sitemap and alternate pairs, localized legal/footer links, absent translations, private and plugin route exclusions, and formatting in all six languages. Run all package checks and confirm the public pages and text practice meet the same locale coverage before public rollout.

## Task 5 — Validate voice and release per locale

**Files** — `agent/src/careersim_agent/voice/{worker,turns,persona_voice}.py`, provider adapters under `agent/src/careersim_agent/voice/providers/`, `agent/src/careersim_agent/services/eval_service.py`, `api/src/modules/voice/voice.service.ts`, web voice controls, and `VOICE_MODE.md`.

**Contract** — Voice availability for a language depends on verified speech recognition and a synthesis voice in the configured provider pair. The worker uses the persisted practice locale and the provider's appropriate language code. Captions, fixed notices, and supported coaching feedback use that locale. The session can continue in text when voice is unavailable.

- [ ] Extend `api/tests/voice.routes.test.ts` and agent voice worker, provider, and evaluation tests. Cover locale hints for Russian and Hindi, a matching voice choice, localized stall and time notices, English fallback for legacy state, and consistent call eligibility when a provider lacks a supported locale. Preserve current group-scene eligibility.
- [ ] Validate the existing multilingual-capable adapters on preview with Russian first, then the other four languages. Use fluent speakers, common workplace terms, and accent samples. Include Hindi with common English workplace terms. Check transcription, pronunciation, turn timing, interruption, captions, and provider failure recovery.
- [ ] Enable localized filler and pacing feedback only where validated. Run `uv run pytest` and `pnpm test` in API and web. Record the tested provider/model/voice combinations and any locale gaps in `VOICE_MODE.md`. Release support only for combinations that pass the speech and text journey checks.

## Russian pilot status

The first implementation covers optional language selection, the Russian homepage and catalog, localized account email flows, and an independent practice language persisted through text turns and debriefs. It uses the existing Next.js proxy and a locale-scoped app layout. Browser preferences are advisory.

Automated verification covered the locale matcher, suggestion dismissal, switching between site and practice languages, Russian auth emails, the agent's locale state, and migration of generated plugin routes. The Astro build and Next.js Webpack build emitted Russian and English HTML. The local environment denied loopback binding for Turbopack and three socket-based API tests. A live model conversation and fluent copy review remain part of the [local verification](../../INTERNATIONALIZATION.md#russian-pilot-for-local-review).

## Review before expansion

Review the proposed URL behavior, Russian pilot, and independent session language together. Use Hindi for the fifth language. A production rollout needs translation review and live voice checks. The Russian text pilot is the current implementation. Additional languages, Ghost content, business and legal translations, and voice provider testing follow local review.

'use client';

import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import React, { useEffect, useRef, useState } from 'react';
import clsx from 'clsx';

import type { Message, AssistantMessage, SessionParticipant } from '@/lib/types';
import { MarkdownMessage } from '@/components/ui/MarkdownMessage';
import { PersonaAvatar } from '@/components/ui/PersonaAvatar';

import { TypingIndicator } from './TypingIndicator';

/**
 * Minimal persona reference used to render the avatar gutter on AI bubbles.
 * The session page derives this from the `SimulationDetail` it has already
 * fetched; missing fields silently fall back to initials.
 */
export interface ChatPersona {
  name: string;
  avatarUrl?: string | null;
  slug?: string | null;
  role?: string | null;
}

interface ChatTranscriptProps {
  messages: Message[];
  renderMessageActions?: (message: Message) => React.ReactNode;
  /**
   * Optimistic user messages (shown immediately after send, before `done`).
   * More than one when the user fires several messages before the persona
   * replies — each renders as its own bubble, matching how the batch is
   * persisted.
   */
  pendingHumans?: string[];
  /**
   * AI bubbles from an interrupted turn. They are already persisted
   * server-side (the API persists each streamed message before forwarding
   * it) and are kept on screen — rendered before the new pending humans,
   * matching the real chronology — until a refetch/`done` lands them in
   * `messages`.
   */
  keptBurst?: (string | AssistantMessage)[];
  /**
   * AI messages already delivered within the current burst but not yet
   * persisted via `done`. Each renders as its own "pending" bubble so the
   * typing indicator can appear between them while the persona "types"
   * the next follow-up.
   */
  burstedAssistant?: (string | AssistantMessage)[];
  /** Currently-streaming AI message content (the in-flight bubble). */
  pendingAssistant?: string | AssistantMessage | null;
  participants?: SessionParticipant[];
  /**
   * True while the turn stream is open and the persona may still be
   * "typing": before the first message of a turn, during follow-up
   * generation between burst messages (each a separate agent-side LLM
   * call), and during the simulated typing pause. Renders as dots below
   * the latest bubble until `done` clears it.
   */
  isWaiting?: boolean;
  /**
   * Persona metadata used to render avatars next to AI bubbles. When
   * undefined the transcript falls back to the original avatar-less layout
   * (e.g. while the simulation detail is still loading).
   */
  persona?: ChatPersona;
}

export const ChatTranscript: React.FC<ChatTranscriptProps> = ({
  messages,
  renderMessageActions,
  pendingHumans,
  keptBurst,
  burstedAssistant,
  pendingAssistant,
  participants,
  isWaiting,
  persona,
}) => {
  const t = useTranslate();
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Always snap to the bottom on any content change — new human message,
  // new AI chunk, typing indicator toggling, etc. We scroll the inner
  // container only and never the window.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, pendingHumans, keptBurst, burstedAssistant, pendingAssistant, isWaiting]);

  const empty =
    messages.length === 0 &&
    (pendingHumans?.length ?? 0) === 0 &&
    (keptBurst?.length ?? 0) === 0 &&
    !pendingAssistant &&
    !isWaiting &&
    (burstedAssistant?.length ?? 0) === 0;

  // Build a flat ordered list with metadata so we can decide which AI bubbles
  // should show the avatar (first AI in a streak) vs. align to the same
  // gutter without one (subsequent bursts/follow-ups). Persisted messages
  // come first, then an interrupted turn's kept AI bubbles, then the
  // in-flight pendingHumans, then the current AI burst — chronological for
  // interrupts (the persona's partial reply precedes the new human message).
  const items: BubbleItem[] = [];
  for (const m of messages) {
    // Older messages persisted before voice tagging have no `source`;
    // treat them as text so they render outside any voice-call block.
    items.push({ ...m, key: m.event_id ?? m.id, source: m.source ?? 'text' });
  }
  // Pending bubbles only ever appear in live text chat (voice mode swaps the
  // composer/transcript for the call surface), so they are always text.
  keptBurst?.forEach((content, i) => {
    items.push(assistantItem(content, `kept-${i}`));
  });
  pendingHumans?.forEach((content, i) => {
    items.push({
      key: `pending-human-${i}`,
      role: 'human',
      content,
      source: 'text',
    });
  });
  burstedAssistant?.forEach((content, i) => {
    items.push(assistantItem(content, `burst-${i}`));
  });
  if (pendingAssistant) {
    items.push(assistantItem(pendingAssistant, 'pending-ai'));
  }

  // Interleave the bubbles with "voice call" dividers: a run of one or more
  // consecutive voice-sourced messages is wrapped with a START block before
  // it and an END block after it. Multiple calls in one session naturally
  // produce multiple paired blocks; a call whose messages are the tail of
  // the transcript gets a trailing END block.
  const rendered: React.ReactNode[] = [];
  const savedMessages = new Map(messages.map((m) => [m.event_id ?? m.id, m]));
  let inVoiceBlock = false;
  items.forEach((item, idx) => {
    const prev = items[idx - 1];
    const sourceChanged = (prev?.source ?? item.source) !== item.source;
    if (item.source === 'voice' && !inVoiceBlock) {
      rendered.push(<CallDivider key={`call-start-${item.key}`} variant="start" />);
      inVoiceBlock = true;
    } else if (item.source !== 'voice' && inVoiceBlock) {
      rendered.push(<CallDivider key={`call-end-${item.key}`} variant="end" />);
      inVoiceBlock = false;
    }
    // Avatar on the *first* AI bubble of a consecutive AI streak, and again
    // whenever a voice-call divider breaks the streak — so the persona is
    // re-identified at the top of each call segment.
    const showAvatar = item.role === 'ai' && (prev?.role !== 'ai' || sourceChanged || prev?.actor_id !== item.actor_id);
    const participant = participants?.find((p) => p.actor_id === item.actor_id);
    const speaker = participant
      ? { name: item.actor_name || participant.name, slug: participant.persona_slug, role: participant.role }
      : item.actor_name ? { ...persona, name: item.actor_name } : persona;
    rendered.push(
      <Bubble
        key={item.key}
        role={item.role}
        content={item.content}
        createdAt={item.created_at}
        persona={speaker}
        showAvatar={showAvatar}
      />,
    );
    const saved = savedMessages.get(item.key);
    if (saved && renderMessageActions) {
      rendered.push(<div key={`actions-${item.key}`}>{renderMessageActions(saved)}</div>);
    }
  });
  if (inVoiceBlock) {
    rendered.push(<CallDivider key="call-end-final" variant="end" />);
  }

  return (
    <div
      ref={containerRef}
      className="flex-1 min-h-0 space-y-3 overflow-y-auto overscroll-contain pr-2"
    >
      {empty && (
        <p className="text-sm text-secondary-600 dark:text-secondary-400">
          {t("No messages yet. Send the first one below.")}
        </p>
      )}
      {rendered}
      {isWaiting && (
        <TypingIndicator
          persona={persona}
          // Only label on a fresh AI streak (start of a turn). Suppressed
          // during the typing pause between burst follow-ups, where the
          // last item is already an AI bubble.
          showLabel={items[items.length - 1]?.role !== 'ai'}
        />
      )}
    </div>
  );
};

function assistantItem(message: string | AssistantMessage, key: string): BubbleItem {
  const data = typeof message === "string" ? { content: message } : message;
  return { ...data, key: data.event_id ?? key, role: "ai", source: "text" };
}

interface BubbleItem extends AssistantMessage {
  key: string;
  role: 'human' | 'ai';
  content: string;
  created_at?: Message['created_at'];
  /** Origin of the message — drives the voice-call divider grouping. */
  source: 'text' | 'voice';
}

interface BubbleProps {
  role: 'human' | 'ai';
  content: string;
  createdAt?: Message['created_at'];
  persona?: ChatPersona;
  /** Render the persona avatar in the gutter (AI bubbles only). */
  showAvatar?: boolean;
}

const Bubble: React.FC<BubbleProps> = ({
  role,
  content,
  createdAt,
  persona,
  showAvatar,
}) => {
  const isHuman = role === 'human';

  if (isHuman) {
    return (
      <div className="flex justify-end">
        <div
          className={clsx(
            'min-w-0 max-w-[85%] px-3 sm:px-4 py-3 border-2 shadow-retro-2 dark:shadow-retro-dark-2',
            'bg-primary-100 dark:bg-primary-900 border-black dark:border-retro-ink-dark',
          )}
        >
          <MarkdownMessage content={content} />
          <MessageTime createdAt={createdAt} />
        </div>
      </div>
    );
  }

  // AI bubble: avatar gutter on the left so multi-line content wraps under
  // the bubble (not under the avatar). When `showAvatar` is false we keep
  // the same gutter width with a transparent spacer so consecutive bursts
  // line up cleanly. The "Name · Title" label sits above the bubble in the
  // same column and only renders on the first AI bubble of a streak (paired
  // with the avatar) — repeating it on every burst follow-up would be noisy.
  const showLabel = Boolean(persona && showAvatar);
  return (
    <div role="group" aria-label={`${persona?.name ?? "Assistant"} message`} className="flex items-start gap-2 justify-start">
      {persona && showAvatar ? (
        <PersonaAvatar
          name={persona.name}
          avatarUrl={persona.avatarUrl}
          slug={persona.slug}
          roleHint={persona.role}
          size={36}
          previewOnHover
        />
      ) : (
        <span className="h-9 w-9 shrink-0" aria-hidden />
      )}
      <div className="min-w-0 max-w-[calc(100%-2.75rem)] sm:max-w-[85%]">
        {showLabel && (
          <PersonaLabel name={persona!.name} role={persona!.role} />
        )}
        <div
          className={clsx(
            'px-3 sm:px-4 py-3 border-2 shadow-retro-2 dark:shadow-retro-dark-2',
            'bg-white dark:bg-retro-surface-dark border-black dark:border-retro-ink-dark',
          )}
        >
          <MarkdownMessage content={content} />
          <MessageTime createdAt={createdAt} />
        </div>
      </div>
    </div>
  );
};

function MessageTime({ createdAt }: { createdAt?: Message['created_at'] }) {
  const locale = useLocale();
  const [firstShownAt] = useState(() => new Date().toISOString());
  const timestamp = createdAt ?? firstShownAt;
  const date = new Date(timestamp);
  return (
    <time
      dateTime={timestamp}
      title={date.toLocaleString(locale)}
      className="mt-1 block text-right text-xs leading-4 tabular-nums text-secondary-600 dark:text-secondary-400"
    >
      {date.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}
    </time>
  );
}

/**
 * Compact "Name · Title" header rendered above the first bubble of an AI
 * streak. Mirrors familiar chat UIs (Slack, iMessage groups) so the user
 * has immediate context for who's talking and in what role.
 */
const PersonaLabel: React.FC<{ name: string; role?: string | null }> = ({
  name,
  role,
}) => (
  <div className="mb-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs leading-tight">
    <span className="font-semibold text-retro-ink dark:text-retro-ink-dark">
      {name}
    </span>
    {role && (
      <span className="text-secondary-600 dark:text-secondary-400">
        {role}
      </span>
    )}
  </div>
);

/**
 * Full-width separator that brackets a run of voice-call messages so the user
 * can tell at a glance which part of the transcript was spoken vs. typed.
 * Rendered once when the transcript transitions text→voice (`start`) and once
 * when it transitions back voice→text or the call's messages end the log
 * (`end`).
 */
const CallDivider: React.FC<{ variant: 'start' | 'end' }> = ({ variant }) => {
  const t = useTranslate();
  const label = variant === 'start' ? t("Voice call started") : t("Voice call ended");
  return (
    <div
      className="flex items-center gap-3 py-1 text-secondary-600 dark:text-secondary-400"
      role="separator"
      aria-label={label}
    >
      <span className="h-px flex-1 bg-black/30 dark:bg-retro-ink-dark/40" aria-hidden />
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
        <PhoneGlyph variant={variant} />
        {label}
      </span>
      <span className="h-px flex-1 bg-black/30 dark:bg-retro-ink-dark/40" aria-hidden />
    </div>
  );
};

const PhoneGlyph: React.FC<{ variant: 'start' | 'end' }> = ({ variant }) => (
  <svg
    width="13"
    height="13"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
    className={clsx(variant === 'end' && 'opacity-70')}
  >
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
    {variant === 'end' && <line x1="2" y1="2" x2="22" y2="22" />}
  </svg>
);

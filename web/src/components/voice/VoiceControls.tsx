'use client';

import React from 'react';
import clsx from 'clsx';

import { Button } from '@/components/ui/Button';
import { useLocale, useTranslate } from '@/contexts/LocaleContext';
import { formatMessage } from '@/lib/locales';

interface VoiceControlsProps {
  isMuted: boolean;
  onToggleMute: () => void;
  onEndCall: () => void;
  /** Total seconds elapsed in the current call; surfaced as MM:SS. */
  elapsedSeconds: number;
  /**
   * Remaining seconds in the user's daily voice budget. `null` means
   * the deployment doesn't enforce a quota. Negative values are
   * clamped at 0 for display.
   */
  quotaRemainingSeconds: number | null;
  /** Connection status — drives the colour pip + assistive label. */
  status: 'connecting' | 'live' | 'reconnecting' | 'ended';
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

const statusLabel: Record<VoiceControlsProps['status'], string> = {
  connecting: 'Connecting…',
  live: 'Live',
  reconnecting: 'Reconnecting…',
  ended: 'Call ended',
};

const statusPipClass: Record<VoiceControlsProps['status'], string> = {
  connecting: 'bg-yellow-400 animate-pulse',
  live: 'bg-green-500',
  reconnecting: 'bg-yellow-400 animate-pulse',
  ended: 'bg-gray-400',
};

export function VoiceControls({
  isMuted,
  onToggleMute,
  onEndCall,
  elapsedSeconds,
  quotaRemainingSeconds,
  status,
}: VoiceControlsProps) {
  const t = useTranslate();
  const locale = useLocale();
  const budget = quotaRemainingSeconds === null ? null : formatClock(quotaRemainingSeconds);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-2 border-black dark:border-retro-ink-dark bg-white dark:bg-retro-surface-dark px-2 py-1.5 sm:px-3 sm:py-2 shadow-retro-2 dark:shadow-retro-dark-2">
      <span
        className="flex items-center gap-2 text-xs uppercase tracking-wider2 font-monoRetro"
        aria-live="polite"
      >
        <span
          className={clsx('inline-block h-2 w-2 rounded-full', statusPipClass[status])}
          aria-hidden
        />
        {t(statusLabel[status])}
      </span>
      <span className="font-monoRetro text-sm tabular-nums" aria-label={t("Call duration")}>
        {formatClock(elapsedSeconds)}
      </span>
      {budget !== null && (
        <span
          className="text-xs text-retro-ink-mute dark:text-retro-ink-mute-dark font-monoRetro"
          aria-label={formatMessage(t("Voice budget remaining: {time}"), { time: budget }, locale)}
          title={t("Daily voice budget remaining")}
        >
          {formatMessage(t("Budget: {time}"), { time: budget }, locale)}
        </span>
      )}
      <div className="ml-auto flex gap-2">
        <Button
          variant={isMuted ? 'secondary' : 'outline'}
          size="sm"
          onClick={onToggleMute}
          aria-pressed={isMuted}
          aria-label={isMuted ? t("Unmute microphone") : t("Mute microphone")}
        >
          {isMuted ? t("Unmute") : t("Mute")}
        </Button>
        <Button
          variant="danger"
          size="sm"
          onClick={onEndCall}
          aria-label={t("End call")}
        >
          {t("End call")}
        </Button>
      </div>
    </div>
  );
}

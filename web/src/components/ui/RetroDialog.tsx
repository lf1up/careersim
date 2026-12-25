'use client';

import { useTranslate } from '@/contexts/LocaleContext';
import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';

export interface RetroDialogProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children?: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}

export const RetroDialog: React.FC<RetroDialogProps> = ({
  open,
  onClose,
  title,
  children,
  className,
  bodyClassName,
}) => {
  const t = useTranslate();
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  const titleId = title ? 'retro-dialog-title' : undefined;
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div
        className="absolute inset-0 bg-black/30 dark:bg-black/60"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="absolute inset-0 flex items-center justify-center p-4"
        onClick={onClose}
      >
        <div
          className={clsx(
            'retro-card w-full max-w-lg max-h-[90vh] overflow-y-auto',
            className,
          )}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          onClick={(e) => e.stopPropagation()}
        >
          {title && (
            <div className="px-6 py-4 border-b-2 border-black dark:border-retro-ink-dark flex items-start justify-between gap-4">
              <h3
                id={titleId}
                className="text-xl font-semibold text-retro-ink dark:text-retro-ink-dark"
              >
                {title}
              </h3>
              <button
                type="button"
                onClick={onClose}
                aria-label={t("Close dialog")}
                className="retro-btn-base bg-red-600 dark:bg-red-500 text-white px-2 py-0.5 text-lg leading-none hover:opacity-90"
              >
                ×
              </button>
            </div>
          )}
          <div className={clsx('p-6', bodyClassName)}>{children}</div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export interface RetroTabsProps {
  tabs: { id: string; label: string; content: React.ReactNode }[];
  activeId: string;
  onChange: (id: string) => void;
  className?: string;
}

export const RetroTabs: React.FC<RetroTabsProps> = ({
  tabs,
  activeId,
  onChange,
  className,
}) => {
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = tabs.findIndex((t) => t.id === activeId);
    if (e.key === 'ArrowRight') {
      const next = tabs[(idx + 1) % tabs.length];
      onChange(next.id);
    } else if (e.key === 'ArrowLeft') {
      const prev = tabs[(idx - 1 + tabs.length) % tabs.length];
      onChange(prev.id);
    }
  };
  return (
    <div className={clsx('retro-card', className)}>
      <div
        className="px-4 py-2 border-b-2 border-black dark:border-retro-ink-dark flex gap-2 overflow-x-auto"
        role="tablist"
        onKeyDown={onKeyDown}
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => onChange(t.id)}
            className={clsx(
              'retro-btn-base text-sm px-3 py-1',
              activeId === t.id
                ? 'bg-yellow-300 dark:bg-yellow-500'
                : 'bg-white dark:bg-retro-surface-dark dark:text-retro-ink-dark',
            )}
            aria-selected={activeId === t.id}
            role="tab"
            tabIndex={activeId === t.id ? 0 : -1}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="p-4" role="tabpanel">
        {tabs.find((t) => t.id === activeId)?.content}
      </div>
    </div>
  );
};

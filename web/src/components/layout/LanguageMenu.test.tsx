import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/contexts/LocaleContext';
import { LanguageMenu } from './LanguageMenu';

it('links to the language setting in the other locale and marks the current language', () => {
  render(<LocaleProvider locale="ru"><LanguageMenu /></LocaleProvider>);

  const russian = screen.getByRole('link', { name: 'Русский' });
  expect(russian).toHaveAttribute('aria-current', 'true');
  expect(russian).toHaveAttribute('href', '/ru/profile#language');

  const english = screen.getByRole('link', { name: 'English' });
  expect(english).not.toHaveAttribute('aria-current');
  expect(english).toHaveAttribute('href', '/profile#language');
});

it('switches from the current page and keeps its query and fragment', () => {
  const originalUrl = window.location.href;
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { setItem });
  window.history.replaceState(null, '', '/ru/dashboard?tab=recent#activity');
  try {
    render(<LocaleProvider locale="ru"><LanguageMenu pathname="/dashboard" /></LocaleProvider>);
    const english = screen.getByRole('link', { name: 'English' });
    expect(english).toHaveAttribute('href', '/dashboard');
    english.addEventListener('click', event => event.preventDefault());
    fireEvent.click(english);
    expect(english).toHaveAttribute('href', '/dashboard?tab=recent#activity');
    expect(setItem).toHaveBeenCalledWith('careersim-language', 'en');
  } finally {
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', originalUrl);
  }
});

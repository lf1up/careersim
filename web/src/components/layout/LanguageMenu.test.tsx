import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/contexts/LocaleContext';
import { LanguageMenu } from './LanguageMenu';

vi.mock('next/navigation', () => ({ usePathname: () => '/simulations/brenda' }));

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('offers Russian to a Russian-speaking visitor without navigating and remembers dismissal', () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ru-RU', 'en']);
  const renderMenu = () => render(<LanguageMenu />);
  const first = renderMenu();
  expect(screen.getByText('Хотите читать сайт по-русски?')).toBeVisible();
  expect(window.localStorage.getItem('careersim-language')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Нет, спасибо' }));
  first.unmount();

  renderMenu();
  expect(screen.getByText('Хотите читать сайт по-русски?')).not.toBeVisible();
  expect(screen.getAllByText('Русский')[0]).toHaveAttribute('href', '/ru/simulations/brenda');
});

it('offers the matching unprefixed English page on the Russian interface', () => {
  render(<LocaleProvider locale="ru"><LanguageMenu /></LocaleProvider>);
  expect(screen.getByText('Язык')).toBeVisible();
  expect(screen.getByText('English')).toHaveAttribute('href', '/simulations/brenda');
});

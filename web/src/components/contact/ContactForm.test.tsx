import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocaleProvider } from '@/contexts/LocaleContext';
vi.mock('@/components/auth/AltchaWidget', () => ({ AltchaWidget: ({ onVerified }: { onVerified: (value: string) => void }) => <button type="button" onClick={() => onVerified('proof')}>Verify human</button> }));
import { ContactForm } from './ContactForm';
afterEach(() => vi.unstubAllGlobals());
it('localizes the accessible message-length hint in Russian', () => {
  render(<LocaleProvider locale="ru"><ContactForm reason="general" /></LocaleProvider>);
  expect(screen.getByRole('textbox', { name: 'Сообщение' })).toHaveAccessibleDescription('Минимум 20 символов.');
});

it.each(['higher-limits', 'pro'] as const)('sends a %s personal contact without company using shared CAPTCHA endpoint', async (reason) => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal('fetch', fetcher);
  render(<ContactForm reason={reason} />);
  expect(screen.getByLabelText('Reason')).toHaveValue(reason);
  expect(screen.getByRole('textbox', { name: /Company/ })).not.toBeRequired();
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveAccessibleDescription('At least 20 characters.');
  expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sam' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'I would like to discuss higher practice limits.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify human' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await screen.findByText('Your message has been sent.');
  const [url, init] = fetcher.mock.calls[0];
  expect(url).toBe('/api/contact');
  expect(init.body.get('audience')).toBe('personal');
  expect(init.body.get('reason')).toBe(reason);
  expect(init.body.get('altcha')).toBe('proof');
});
it('shows delivery failure and requires a new human check', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: 'Too many inquiries.' }, { status: 429 })));
  render(<ContactForm reason="general" />);
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Sam' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'I have a detailed question about practice sessions.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Verify human' }));
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await screen.findByText('Too many inquiries.');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
});

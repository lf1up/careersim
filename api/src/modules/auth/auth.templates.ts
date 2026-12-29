import type { Locale } from '../../agent/locales.js';
import { authCopy } from './auth.copy.js';
import type { MailMessage } from '../../plugins/mailer.js';

function shell(
  productName: string,
  title: string,
  body: string,
  cta?: { label: string; url: string },
  locale: Locale = 'en',
): string {
  return `<!DOCTYPE html>
<html lang="${locale}">
  <body style="font-family: -apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif; background: #f5f1e8; padding: 24px; color: #1a1a1a;">
    <div style="max-width: 480px; margin: 0 auto; background: #fff; border: 2px solid #000; box-shadow: 4px 4px 0 #000; padding: 24px;">
      <h1 style="font-size: 20px; margin: 0 0 16px;">${escapeHtml(title)}</h1>
      ${body}
      ${
        cta
          ? `<p style="margin: 24px 0 0;"><a href="${escapeAttr(cta.url)}" style="display: inline-block; background: #ffd966; color: #1a1a1a; border: 2px solid #000; padding: 10px 16px; text-decoration: none; font-weight: 600;">${escapeHtml(cta.label)}</a></p>
             <p style="margin: 16px 0 0; font-size: 12px; color: #666;">${escapeHtml(authCopy[locale].linkHelp)}<br/><span style="word-break: break-all;">${escapeHtml(cta.url)}</span></p>`
          : ''
      }
      <p style="margin: 24px 0 0; font-size: 12px; color: #666;">— ${escapeHtml(productName)}</p>
    </div>
  </body>
</html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function escapeAttr(s: string): string {
  return escapeHtml(s);
}

function fill(template: string, product: string, code = ''): string {
  return template.replace(/\{(product|code)\}/g, (_match, key) => key === 'product' ? product : code);
}

function emailWithCode(
  kind: 'verify' | 'changeEmail',
  to: string,
  code: string,
  product: string,
  locale: Locale,
): MailMessage {
  const copy = authCopy[locale][kind];
  const title = fill(copy.title, product);
  const intro = fill(copy.htmlIntro, product);
  const body = `<p>${escapeHtml(intro)}</p>
    <p style="font-size: 28px; letter-spacing: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin: 16px 0; padding: 12px; border: 2px solid #000; background: #fffbe6; text-align: center;">${escapeHtml(code)}</p>
    <p style="margin: 0; font-size: 13px; color: #555;">${escapeHtml(copy.htmlNote ?? '')}</p>`;
  return {
    to,
    subject: fill(copy.subject, product, code),
    text: [fill(copy.textIntro, product), fill(copy.textCode ?? '{code}', product, code), copy.textNote].join('\n\n'),
    html: shell(product, title, body, undefined, locale),
  };
}

function emailWithLink(
  kind: 'login' | 'reset',
  to: string,
  url: string,
  product: string,
  locale: Locale,
): MailMessage {
  const copy = authCopy[locale][kind];
  const note = copy.htmlNote ? `<p style="margin: 16px 0 0; font-size: 13px; color: #555;">${escapeHtml(copy.htmlNote)}</p>` : '';
  return {
    to,
    subject: fill(copy.subject, product),
    text: [fill(copy.textIntro, product), url, copy.textNote].join('\n\n'),
    html: shell(
      product,
      fill(copy.title, product),
      `<p>${escapeHtml(fill(copy.htmlIntro, product))}</p>${note}`,
      copy.button ? { label: copy.button, url } : undefined,
      locale,
    ),
  };
}

export function verifyEmailMail(email: string, code: string, productName: string, locale: Locale = 'en'): MailMessage {
  return emailWithCode('verify', email, code, productName, locale);
}

export function loginLinkMail(email: string, url: string, productName: string, locale: Locale = 'en'): MailMessage {
  return emailWithLink('login', email, url, productName, locale);
}

export function resetPasswordMail(email: string, url: string, productName: string, locale: Locale = 'en'): MailMessage {
  return emailWithLink('reset', email, url, productName, locale);
}

export function changeEmailMail(newEmail: string, code: string, productName: string, locale: Locale = 'en'): MailMessage {
  return emailWithCode('changeEmail', newEmail, code, productName, locale);
}

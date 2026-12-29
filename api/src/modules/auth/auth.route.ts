import type { Locale } from '../../agent/locales.js';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';

import type { AppDatabase } from '../../db/client.js';
import { authSessions, type UserRow } from '../../db/schema.js';
import { SESSION_COOKIE } from '../../plugins/auth.js';
import { badRequest } from '../../plugins/errors.js';
import { rateLimitPolicy } from '../../plugins/rate-limit.js';
import { createAuthService, type UserDto } from './auth.service.js';
import {
  authResponseSchema,
  changeEmailConfirmRequestSchema,
  changeEmailRequestSchema,
  changePasswordRequestSchema,
  consumeMagicLinkRequestSchema,
  credentialsSchema,
  emailOnlyRequestSchema,
  meResponseSchema,
  noContentResponseSchema,
  pendingRegistrationResponseSchema,
  registerRequestSchema,
  resendVerificationRequestSchema,
  resetPasswordRequestSchema,
  userSchema,
  verifyEmailRequestSchema,
} from './auth.schema.js';
import {
  changeEmailMail,
  loginLinkMail,
  resetPasswordMail,
  verifyEmailMail,
} from './auth.templates.js';

interface AuthRouteOptions {
  db: AppDatabase;
  webAppUrl: string;
  mailProductName: string;
  /** Drives the cookie's `Secure` attribute (on in production only). */
  nodeEnv?: string;
  /**
   * JWT lifetime string (e.g. '7d', '1h') — mirrored into the session
   * cookie's Max-Age so the browser drops it when the token expires.
   * Unparseable values fall back to a browser-session cookie.
   */
  jwtExpiresIn?: string;
}

/** Parse a JWT-style lifetime ('30s', '15m', '1h', '7d') into seconds. */
function expiresInToSeconds(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const match = /^(\d+)\s*([smhd])$/i.exec(value.trim());
  if (!match) return undefined;
  const n = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const factor = unit === 's' ? 1 : unit === 'm' ? 60 : unit === 'h' ? 3600 : 86400;
  return n * factor;
}

function buildLinkUrl(webAppUrl: string, path: string, token: string, locale?: Locale): string {
  const base = webAppUrl.replace(/\/$/, '');
  return `${base}${locale && locale !== 'en' ? `/${locale}` : ''}${path}?token=${encodeURIComponent(token)}`;
}

export const authRoutes: FastifyPluginAsyncZod<AuthRouteOptions> = async (app, opts) => {
  const service = createAuthService(opts.db);
  const cookieMaxAge = expiresInToSeconds(opts.jwtExpiresIn);

  async function signUser(user: UserRow): Promise<string> {
    return app.issueSessionToken(user);
  }

  /**
   * Issue the JWT both ways: in the JSON body (Bearer clients — CLI,
   * mobile, tests) AND as an httpOnly session cookie (browser clients).
   * The cookie is host-only, SameSite=Lax, and Secure in production, so
   * the web app never has to touch the token in JavaScript.
   */
  function setSessionCookie(reply: FastifyReply, token: string): void {
    reply.setCookie(SESSION_COOKIE, token, {
      httpOnly: true,
      path: '/',
      sameSite: 'lax',
      secure: opts.nodeEnv === 'production',
      ...(cookieMaxAge !== undefined ? { maxAge: cookieMaxAge } : {}),
    });
  }

  // -- Registration + email verification --------------------------------

  app.post(
    '/auth/register',
    {
      config: { rateLimit: rateLimitPolicy.register() },
      schema: {
        tags: ['auth'],
        summary: 'Begin signup (optionally with a password)',
        description:
          'Creates an unverified account and emails a 6-digit confirmation code. ' +
          'If `password` is omitted the account is created passwordless and the user ' +
          'can either finish sign-in via the code here or request a magic link later.',
        body: registerRequestSchema,
        response: { 202: pendingRegistrationResponseSchema },
      },
    },
    async (request, reply) => {
      const { email, password, altcha } = request.body;
      await app.altcha.verify(altcha);
      const issued = await service.startRegistration(email, password);
      await app.mailer.send(
        verifyEmailMail(issued.user.email, issued.code, opts.mailProductName, request.body.locale),
      );
      reply.code(202).send({ pending: true as const, email: issued.user.email });
    },
  );

  app.post(
    '/auth/resend-verification',
    {
      config: { rateLimit: rateLimitPolicy.emailSendByMailbox() },
      schema: {
        tags: ['auth'],
        summary: 'Resend the 6-digit email confirmation code',
        description:
          'Not captcha-gated on purpose: the only way to create a pending-verification ' +
          'record is to hit /auth/register (which is captcha-gated), so an attacker ' +
          "cannot cheaply manufacture targets here. Abuse is capped by the " +
          'per-mailbox rate limit (3/hour).',
        body: resendVerificationRequestSchema,
        response: { 200: noContentResponseSchema },
      },
    },
    async (request) => {
      const issued = await service.resendVerification(request.body.email);
      if (issued) {
        await app.mailer.send(
          verifyEmailMail(issued.user.email, issued.code, opts.mailProductName, request.body.locale),
        );
      }
      return { ok: true as const };
    },
  );

  app.post(
    '/auth/verify-email',
    {
      config: { rateLimit: rateLimitPolicy.verifyCode() },
      schema: {
        tags: ['auth'],
        summary: 'Exchange a 6-digit code for a JWT',
        body: verifyEmailRequestSchema,
        response: { 200: authResponseSchema },
      },
    },
    async (request, reply) => {
      const { email, code, password } = request.body;
      const user = await service.verifyEmail(email, code, password);
      const token = await signUser(user);
      setSessionCookie(reply, token);
      return { token, user: service.toDto(user) };
    },
  );

  // -- Password login --------------------------------------------------

  app.post(
    '/auth/login',
    {
      config: { rateLimit: rateLimitPolicy.login() },
      schema: {
        tags: ['auth'],
        summary: 'Exchange credentials for a JWT',
        body: credentialsSchema,
        response: { 200: authResponseSchema },
      },
    },
    async (request, reply) => {
      const { email, password, altcha } = request.body;
      await app.altcha.verify(altcha);
      const user = await service.verifyCredentials(email, password);
      const token = await signUser(user);
      setSessionCookie(reply, token);
      return { token, user: service.toDto(user) };
    },
  );

  // -- Magic-link login ------------------------------------------------

  app.post(
    '/auth/login/email-link',
    {
      config: { rateLimit: rateLimitPolicy.emailLinkByMailbox() },
      schema: {
        tags: ['auth'],
        summary: 'Email a single-use sign-in link',
        body: emailOnlyRequestSchema,
        response: { 200: noContentResponseSchema },
      },
    },
    async (request) => {
      await app.altcha.verify(request.body.altcha);
      const issued = await service.startEmailLinkLogin(request.body.email);
      if (issued) {
        const url = buildLinkUrl(opts.webAppUrl, '/auth/callback', issued.token, request.body.locale);
        await app.mailer.send(
          loginLinkMail(issued.user.email, url, opts.mailProductName, request.body.locale),
        );
      }
      return { ok: true as const };
    },
  );

  app.post(
    '/auth/magic-link/consume',
    {
      config: { rateLimit: rateLimitPolicy.consumeToken() },
      schema: {
        tags: ['auth'],
        summary: 'Exchange a magic-link token for a JWT',
        body: consumeMagicLinkRequestSchema,
        response: { 200: authResponseSchema },
      },
    },
    async (request, reply) => {
      const user = await service.consumeMagicLink(request.body.token);
      const token = await signUser(user);
      setSessionCookie(reply, token);
      return { token, user: service.toDto(user) };
    },
  );

  // -- Forgot / reset password -----------------------------------------

  app.post(
    '/auth/forgot-password',
    {
      config: { rateLimit: rateLimitPolicy.emailSendByMailbox() },
      schema: {
        tags: ['auth'],
        summary: 'Email a single-use password-reset link',
        body: emailOnlyRequestSchema,
        response: { 200: noContentResponseSchema },
      },
    },
    async (request) => {
      await app.altcha.verify(request.body.altcha);
      const issued = await service.startPasswordReset(request.body.email);
      if (issued) {
        const url = buildLinkUrl(opts.webAppUrl, '/reset-password', issued.token, request.body.locale);
        await app.mailer.send(
          resetPasswordMail(issued.user.email, url, opts.mailProductName, request.body.locale),
        );
      }
      return { ok: true as const };
    },
  );

  app.post(
    '/auth/reset-password',
    {
      config: { rateLimit: rateLimitPolicy.resetPassword() },
      schema: {
        tags: ['auth'],
        summary: 'Set a new password using a reset-link token',
        body: resetPasswordRequestSchema,
        response: { 200: authResponseSchema },
      },
    },
    async (request, reply) => {
      const user = await service.resetPassword(request.body.token, request.body.password);
      const token = await signUser(user);
      setSessionCookie(reply, token);
      return { token, user: service.toDto(user) };
    },
  );

  // -- Logout -----------------------------------------------------------

  app.post(
    '/auth/logout',
    {
      schema: {
        tags: ['auth'],
        summary: 'Clear the httpOnly session cookie',
        description:
          'Revokes the current login session and clears its cookie. ' +
          'Unauthenticated calls are allowed so an expired ' +
          'session can still log out cleanly.',
        response: { 200: noContentResponseSchema },
      },
    },
    async (request, reply) => {
      let session: { sub: string; jti: string } | undefined;
      try {
        session = await request.jwtVerify();
      } catch (error) {
        // Missing or expired credentials must still allow cookie clearing.
        // A store outage must not pretend the session was successfully revoked.
        if ((error as { statusCode?: number }).statusCode !== 401) throw error;
      }
      if (session?.jti) {
        await opts.db.delete(authSessions).where(and(eq(authSessions.id, session.jti), eq(authSessions.userId, session.sub)));
      }
      reply.clearCookie(SESSION_COOKIE, { path: '/' });
      return { ok: true as const };
    },
  );

  // -- /auth/me and profile updates ------------------------------------

  app.get(
    '/auth/me',
    {
      onRequest: [app.authenticate],
      schema: {
        tags: ['auth'],
        summary: 'Return the current user',
        security: [{ bearerAuth: [] }],
        response: {
          200: meResponseSchema,
          404: z.object({ error: z.string(), message: z.string() }),
        },
      },
    },
    async (request, reply) => {
      const user = await service.findById(request.user.sub);
      if (!user) {
        reply.code(404);
        return { error: 'NOT_FOUND', message: 'User not found' };
      }
      return service.toDto(user);
    },
  );

  app.patch(
    '/auth/me/password',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.changePassword() },
      schema: {
        tags: ['auth'],
        summary: 'Set or change your password',
        security: [{ bearerAuth: [] }],
        body: changePasswordRequestSchema,
        response: {
          200: z.object({
            ok: z.literal(true),
            token: z.string(),
            user: userSchema,
          }),
        },
      },
    },
    async (request, reply) => {
      const { currentPassword, newPassword } = request.body;
      const user = await service.changePassword(
        request.user.sub,
        newPassword,
        request.user.authVersion,
        currentPassword,
      );
      const token = await signUser(user);
      setSessionCookie(reply, token);
      return { ok: true as const, token, user: service.toDto(user) };
    },
  );

  app.post(
    '/auth/me/email-change',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.requestEmailChange() },
      schema: {
        tags: ['auth'],
        summary: 'Request an email change; sends a code to the new address',
        security: [{ bearerAuth: [] }],
        body: changeEmailRequestSchema,
        response: { 200: noContentResponseSchema },
      },
    },
    async (request) => {
      const { newEmail, currentPassword } = request.body;
      const issued = await service.startEmailChange(
        request.user.sub,
        newEmail,
        currentPassword,
      );
      if (!issued.newEmail) {
        // Defensive: startEmailChange always returns `newEmail`; if not,
        // surface a 500 rather than emailing the wrong address.
        throw badRequest('Internal: missing target email', 'INTERNAL');
      }
      await app.mailer.send(
        changeEmailMail(issued.newEmail, issued.code, opts.mailProductName, request.body.locale),
      );
      return { ok: true as const };
    },
  );

  app.post(
    '/auth/me/email-change/confirm',
    {
      onRequest: [app.authenticate],
      config: { rateLimit: rateLimitPolicy.confirmEmailChange() },
      schema: {
        tags: ['auth'],
        summary: 'Confirm a pending email change with the 6-digit code',
        security: [{ bearerAuth: [] }],
        body: changeEmailConfirmRequestSchema,
        response: { 200: authResponseSchema },
      },
    },
    async (request, reply) => {
      const user = await service.confirmEmailChange(request.user.sub, request.body.code, request.user.authVersion);
      // Re-issue a JWT because the `email` claim changed.
      const token = await signUser(user);
      setSessionCookie(reply, token);
      return { token, user: service.toDto(user) };
    },
  );

  // Return type re-export hint (helps editor pick up UserDto when hovering).
  const _exportTypeHint: UserDto | undefined = undefined;
  void _exportTypeHint;
};

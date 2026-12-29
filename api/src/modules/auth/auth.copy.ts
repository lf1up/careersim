import type { Locale } from '../../agent/locales.js';

interface EmailCopy {
  subject: string;
  title: string;
  textIntro: string;
  textNote: string;
  textCode?: string;
  htmlIntro: string;
  htmlNote?: string;
  button?: string;
}

interface AuthCopy {
  linkHelp: string;
  verify: EmailCopy;
  changeEmail: EmailCopy;
  login: EmailCopy;
  reset: EmailCopy;
}

export const authCopy: Record<Locale, AuthCopy> = {
  en: {
    linkHelp: "If the button doesn't work, paste this link into your browser:",
    verify: {
      subject: 'Your {product} confirmation code: {code}',
      title: 'Confirm your email',
      textIntro: 'Welcome to {product}!',
      textCode: 'Your 6-digit confirmation code is: {code}',
      textNote: "It expires in 10 minutes. If you didn't start a signup, you can safely ignore this email.",
      htmlIntro: 'Welcome to {product}! Enter this 6-digit code to finish creating your account:',
      htmlNote: "The code expires in 10 minutes. If you didn't request it, ignore this email.",
    },
    changeEmail: {
      subject: 'Confirm your new {product} email: {code}',
      title: 'Confirm your new email',
      textIntro: "We received a request to change a {product} account's email to this address.",
      textCode: 'Your 6-digit confirmation code is: {code}',
      textNote: "It expires in 10 minutes. If you didn't request this, you can safely ignore this email.",
      htmlIntro: "We received a request to change a {product} account's email to this address. Enter this code back in the app to finish the change:",
      htmlNote: "The code expires in 10 minutes. If you didn't request it, ignore this email.",
    },
    login: {
      subject: 'Your {product} sign-in link',
      title: 'Sign in to {product}',
      textIntro: 'Click the link below to sign in to {product}:',
      textNote: "It expires in 60 minutes. If you didn't request it, ignore this email.",
      htmlIntro: 'Click the button below to sign in. The link expires in 60 minutes and can only be used once.',
      button: 'Sign in',
    },
    reset: {
      subject: 'Reset your {product} password',
      title: 'Reset your password',
      textIntro: 'A password reset was requested for your {product} account.\n\nOpen the link below to choose a new password:',
      textNote: "It expires in 30 minutes. If you didn't request this, your account is still safe — just ignore this email.",
      htmlIntro: 'A password reset was requested for your {product} account. Click the button below to choose a new password. The link expires in 30 minutes.',
      htmlNote: "If you didn't request this, ignore this email — your current password stays in effect.",
      button: 'Reset password',
    },
  },
  ru: {
    linkHelp: 'Если кнопка не работает, скопируйте ссылку в браузер:',
    verify: {
      subject: 'Подтвердите почту — {product}: {code}',
      title: 'Подтвердите почту',
      textIntro: 'Добро пожаловать в {product}! Введите шестизначный код, чтобы завершить регистрацию.',
      textNote: 'Код действует 10 минут. Если вы его не запрашивали, проигнорируйте это письмо.',
      htmlIntro: 'Добро пожаловать в {product}! Введите шестизначный код, чтобы завершить регистрацию.',
      htmlNote: 'Код действует 10 минут. Если вы его не запрашивали, проигнорируйте это письмо.',
    },
    changeEmail: {
      subject: 'Подтвердите новый адрес — {product}: {code}',
      title: 'Подтвердите новый адрес',
      textIntro: 'Для аккаунта {product} запрошено изменение адреса. Введите код в приложении, чтобы подтвердить новый адрес.',
      textNote: 'Код действует 10 минут. Если вы его не запрашивали, проигнорируйте это письмо.',
      htmlIntro: 'Для аккаунта {product} запрошено изменение адреса. Введите код в приложении, чтобы подтвердить новый адрес.',
      htmlNote: 'Код действует 10 минут. Если вы его не запрашивали, проигнорируйте это письмо.',
    },
    login: {
      subject: 'Войдите в аккаунт — {product}',
      title: 'Войдите в аккаунт',
      textIntro: 'Откройте ссылку для входа в {product}. Она одноразовая и действует 60 минут.',
      textNote: 'Если вы не запрашивали это письмо, проигнорируйте его.',
      htmlIntro: 'Откройте ссылку для входа в {product}. Она одноразовая и действует 60 минут.',
      htmlNote: 'Если вы не запрашивали это письмо, проигнорируйте его.',
      button: 'Войти',
    },
    reset: {
      subject: 'Сбросьте пароль — {product}',
      title: 'Сбросьте пароль',
      textIntro: 'Откройте ссылку, чтобы задать новый пароль для {product}. Ссылка действует 30 минут.',
      textNote: 'Если вы не запрашивали это письмо, проигнорируйте его.',
      htmlIntro: 'Откройте ссылку, чтобы задать новый пароль для {product}. Ссылка действует 30 минут.',
      htmlNote: 'Если вы не запрашивали это письмо, проигнорируйте его.',
      button: 'Сбросить пароль',
    },
  },
};

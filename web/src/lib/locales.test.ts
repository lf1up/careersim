import { expect, it } from 'vitest';
import { goalCountLabel, localizedPath, unlocalizedPath } from './locales';

it('switches locale while retaining the destination, query and fragment', () => {
  expect(localizedPath('/simulations/brenda?from=home#goals', 'ru')).toBe('/ru/simulations/brenda?from=home#goals');
  expect(localizedPath('/ru/simulations/brenda?from=home#goals', 'en')).toBe('/simulations/brenda?from=home#goals');
});

it('keeps a site-relative destination site-relative when stripping a locale', () => {
  expect(unlocalizedPath('/ru//simulations')).toBe('/simulations');
  expect(localizedPath('/en///simulations', 'en')).toBe('/simulations');
});

it.each([[1, '1 цель'], [2, '2 цели'], [5, '5 целей'], [21, '21 цель'], [111, '111 целей']])(
  'formats %s goals in Russian',
  (count, expected) => expect(goalCountLabel(count, 'ru')).toBe(expected),
);

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const output = new URL('../.vercel/output/static/', import.meta.url);
const homepage = await readFile(new URL('index.html', output), 'utf8');
const siteUrl = homepage.match(/<link\b[^>]*rel="canonical"[^>]*href="([^"]+)"/)?.[1];
assert.ok(siteUrl, 'Homepage canonical URL is missing. Build landing first.');

function footer(html, pageUrl) {
  const markup = html.match(/<footer\b[^>]*>[\s\S]*?<\/footer>/)?.[0];
  assert.ok(markup, `Footer is missing on ${pageUrl}`);
  return markup
    .replace(/href="([^"]+)"/g, (_, href) => `href="${new URL(href, pageUrl).href}"`)
    .replace(/\s+/g, ' ');
}

function mainNavigation(html, pageUrl) {
  const nav = html.match(/<nav\b[^>]*id="nav"[^>]*>[\s\S]*?<\/nav>/)?.[0];
  assert.ok(nav, `Main navigation is missing on ${pageUrl}`);
  return [...nav.matchAll(/href="([^"]+)"/g)].map(([, href]) => new URL(href, pageUrl).href);
}

const expected = footer(homepage, siteUrl);
const withoutLanguageControl = markup => markup.replace(
  /<div\b[^>]*\bdata-careersim-language\b[^>]*>[\s\S]*?<\/details>(?:\s*<aside\b[\s\S]*?<\/aside>)?\s*<\/div>/,
  '',
);
assert.match(expected, /href="[^"]+\/contact"[^>]*>Contact<\/a>/, 'Contact must link to the app Contact page.');

const russian = await readFile(new URL('ru/index.html', output), 'utf8');
const layout = html => [...html.matchAll(/<(?:section|article|button|aside)\b[^>]*\b(?:id|data-panel|data-target)="[^"]+"[^>]*>/g)]
  .map(([element]) => element.match(/\b(?:id|data-panel|data-target)="[^"]+"/g));
assert.deepEqual(layout(russian), layout(homepage), 'English and Russian should use the same sections and demo sections.');
assert.match(russian, /<html lang="ru"/);
assert.match(russian, /Переговоры о зарплате/);
assert.match(russian, /Это верхняя граница нашей вилки/);
assert.equal([...russian.matchAll(/data-example=/g)].length, [...homepage.matchAll(/data-example=/g)].length);
assert.match(footer(russian, new URL('/ru', siteUrl)), /data-careersim-language/);
assert.match(expected, /data-careersim-language/);
assert.doesNotMatch(homepage.match(/<header\b[\s\S]*?<\/header>/)?.[0] ?? '', /data-careersim-language/);
assert.match(homepage, /Перейти на русский/);
assert.match(homepage, /Остаться на английском/);
assert.doesNotMatch(russian, /data-suggestion hidden/);
console.log('English and Russian homepages share their sections, scenario picker, and footer language controls.');

const business = await readFile(new URL('business/index.html', output), 'utf8');
const russianBusiness = await readFile(new URL('ru/business/index.html', output), 'utf8');
assert.deepEqual(layout(russianBusiness), layout(business), 'Both business pages must share their sections.');
assert.match(russian, /href="\/ru\/business"[^>]*>Для бизнеса<\/a>/);
assert.match(business, /<html lang="en"/);
assert.match(russianBusiness, /<html lang="ru"/);
assert.match(russianBusiness, /rel="canonical" href="[^"]+\/ru\/business"/);
for (const html of [business, russianBusiness]) {
  const markup = footer(html, new URL('/business', siteUrl));
  assert.match(markup, /href="[^"]+\/business" lang="en" hreflang="en"/);
  assert.match(markup, /href="[^"]+\/ru\/business" lang="ru" hreflang="ru"/);
  assert.match(html, /action="\/api\/contact"/);
}
assert.match(business, /href="\/ru\/business" hreflang="ru"[^>]*>Перейти на русский/);
assert.doesNotMatch(russianBusiness, /data-suggestion hidden/);
assert.match(russianBusiness, /<altcha-widget[^>]*language="ru"/);
assert.match(russianBusiness, /Запрос на возврат/);
assert.match(russianBusiness, /Проверьте заявку/);
assert.match(russianBusiness, /Отправить заявку/);
assert.match(russianBusiness, /Заявка отправлена/);
console.log('Both business pages share their layout, switch between localized routes, and use the same contact handler.');

const russianFooter = footer(russian, new URL('/ru', siteUrl));
const legalPages = [
  ['privacy', 'Политика конфиденциальности'],
  ['terms', 'Условия использования'],
  ['security', 'Безопасность'],
];
for (const [page, title] of legalPages) {
  const englishPath = `/${page}`;
  const russianPath = `/ru/${page}`;
  const englishUrl = new URL(englishPath, siteUrl).href;
  const russianUrl = new URL(russianPath, siteUrl).href;
  const [englishLegal, russianLegal] = await Promise.all([englishPath, russianPath].map(path =>
    readFile(new URL(`${path.slice(1)}/index.html`, output), 'utf8'),
  ));
  const articleTags = html => html.match(/<article class="legal-content"[^>]*>([\s\S]*?)<\/article>/)?.[1]
    .match(/<\/?(?:h2|h3|ul|li|p|strong|a)\b[^>]*>/g)
    ?.map(tag => tag.replace(/ [^>]+/, ''));
  assert.ok(articleTags(englishLegal));
  assert.deepEqual(articleTags(russianLegal), articleTags(englishLegal), `${page} translations differ in structure.`);
  assert.match(russianLegal, /<html lang="ru"/);
  const heading = russianLegal.match(/<h1 id="legal-title">([\s\S]*?)<\/h1>/)?.[1];
  assert.equal(heading?.replace(/<[^>]+>/g, ''), title);
  const sectionIds = html => [...html.matchAll(/<h2\b[^>]*>/g)]
    .map(([tag]) => tag.match(/\bid="([^"]+)"/)?.[1]);
  const ids = sectionIds(englishLegal);
  assert.ok(ids.length && ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(sectionIds(russianLegal), ids, 'Legal section links must survive language switching.');
  for (const [html, url, homeFooter, homeHtml, homeUrl] of [
    [englishLegal, englishUrl, expected, homepage, siteUrl],
    [russianLegal, russianUrl, russianFooter, russian, new URL('/ru', siteUrl)],
  ]) {
    const markup = footer(html, url);
    assert.deepEqual(mainNavigation(html, url), mainNavigation(homeHtml, homeUrl), `${url} navigation differs from its homepage.`);
    assert.ok(html.includes(`rel="canonical" href="${url}"`));
    assert.ok(html.includes(`hreflang="en" href="${englishUrl}"`));
    assert.ok(html.includes(`hreflang="ru" href="${russianUrl}"`));
    assert.ok(markup.includes(`href="${englishUrl}" lang="en"`));
    assert.ok(markup.includes(`href="${russianUrl}" lang="ru"`));
    assert.equal(withoutLanguageControl(markup), withoutLanguageControl(homeFooter), `${url} footer links differ from its homepage.`);
  }
  assert.ok(russianFooter.includes(`href="${russianUrl}"`));
  assert.ok(footer(russianBusiness, new URL('/ru/business', siteUrl)).includes(`href="${russianUrl}"`));
  if (page === 'privacy') assert.match(russianLegal, /href="\/ru\/security"/);
}
console.log('Both versions of all three legal pages match in structure and link to the right languages.');

const selectorScript = [...homepage.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)]
  .find(([, attributes, code]) => attributes.includes('type="module"') && code.includes('careersim-language-suggestion-seen'))?.[2];
assert.ok(selectorScript, 'The built homepage must include the language suggestion script.');

function visit(languages, saved = new Map()) {
  const suggestion = { hidden: true, querySelector: () => stay };
  const handlers = {};
  const link = { dataset: { choice: 'ru' }, addEventListener: (_, handler) => { handlers.switch = handler; } };
  const stay = { addEventListener: (_, handler) => { handlers.stay = handler; } };
  const menu = {
    querySelector: selector => selector === '[data-suggestion="ru"]' ? suggestion : null,
    querySelectorAll: () => [link],
    hasAttribute: name => name === 'data-keep-location',
  };
  runInNewContext(selectorScript, {
    document: { querySelectorAll: () => [menu] },
    navigator: { languages },
    localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
    location: { search: '?from=test', hash: '#personas' },
    window: { addEventListener() {} },
  });
  return { suggestion, handlers, link, saved };
}

const first = visit(['ru-RU', 'en']);
assert.equal(first.suggestion.hidden, false);
assert.equal(visit(['ru-RU', 'en'], first.saved).suggestion.hidden, true);
first.handlers.stay();
assert.equal(first.suggestion.hidden, true);
assert.equal(first.saved.get('careersim-language'), 'en');
assert.equal(visit(['en-US', 'ru']).suggestion.hidden, true);
assert.equal(visit(['ja-JP']).suggestion.hidden, true);

const switchVisit = visit(['ru']);
switchVisit.handlers.switch();
assert.equal(switchVisit.saved.get('careersim-language'), 'ru');
assert.equal(switchVisit.link.search, '?from=test');
assert.equal(switchVisit.link.hash, '#personas');
console.log('The first-visit suggestion respects browser preferences and remembers the choice.');

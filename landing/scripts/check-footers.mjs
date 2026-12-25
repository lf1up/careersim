import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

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
const homeLinks = mainNavigation(homepage, siteUrl);
assert.match(expected, /href="[^"]+\/contact"[^>]*>Contact<\/a>/, 'Contact must link to the app Contact page.');

for (const page of ['privacy', 'terms', 'security']) {
  const html = await readFile(new URL(`${page}/index.html`, output), 'utf8');
  const url = new URL(page, siteUrl);
  assert.ok(footer(html, url) === expected, `${page} footer differs from the homepage.`);
  assert.deepEqual(mainNavigation(html, url), homeLinks, `${page} navigation differs from the homepage.`);
  const headings = [...html.matchAll(/<h2\b([^>]*)>/g)];
  const ids = headings.map(([, attributes]) => attributes.match(/\bid="([^"]+)"/)?.[1]);
  assert.ok(ids.length && ids.every(Boolean), `${page} sections need IDs for the table of contents.`);
  assert.equal(new Set(ids).size, ids.length, `${page} has duplicate section IDs.`);
}
console.log('Shared navigation, footer links, and legal section IDs passed.');

import {after, afterEach} from 'node:test';

import {type Browser, devices, type Page, webkit} from 'playwright-core';

let browser: Promise<Browser> | undefined;

// root hooks: pages live for one test only, the browser for the whole spec file
afterEach(async function () {
  await Promise.all(((await browser)?.contexts() ?? []).map((context) => context.close()));
});

after(async function () {
  await (await browser)?.close();
});

/** Opens `html` in headless WebKit with a mobile Safari profile, isolated from other pages. */
export async function openPage(html = '<!doctype html><html><body></body></html>'): Promise<Page> {
  browser ??= webkit.launch();
  const context = await (await browser).newContext(devices['iPhone 15']);
  // served from a real origin, which e.g. web storage needs; nothing goes to the network
  await context.route('**/*', (route) => route.fulfill({contentType: 'text/html; charset=utf-8', body: html}));
  const page = await context.newPage();
  // otherwise errors of the page's own scripts and listeners go unnoticed
  page.on('pageerror', (err) => process.stderr.write(`page error: ${err.stack ?? err}\n`));
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      process.stderr.write(`page console: ${message.text()}\n`);
    }
  });
  await page.goto('http://localhost/index.html');
  return page;
}

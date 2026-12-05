import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  APPEARANCE_STORAGE_KEY,
  DEFAULT_APPEARANCE,
  applyAppearanceToDocument,
  getAppearance,
  parseAppearance,
  readAppearance,
  subscribeAppearance,
  updateAppearance,
  writeAppearance,
} from '../src/appearance/appearance.ts';
import { prefersReducedMotion } from '../src/ui/motion.ts';

function withGlobals<T>(dom: JSDOM, run: () => T): T {
  const names = ['window', 'document'] as const;
  const old = names.map((n) => Object.getOwnPropertyDescriptor(globalThis, n));
  Object.defineProperty(globalThis, 'window', { configurable: true, value: dom.window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  try {
    return run();
  } finally {
    names.forEach((n, i) => (old[i] ? Object.defineProperty(globalThis, n, old[i]!) : Reflect.deleteProperty(globalThis, n)));
    dom.window.close();
  }
}

test('parseAppearance returns defaults, accepts valid values and falls back per field', () => {
  assert.deepEqual(parseAppearance(null), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance('not json'), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance('[1]'), DEFAULT_APPEARANCE);
  assert.deepEqual(parseAppearance(JSON.stringify({ theme: 'night', textSize: 'large', motion: 'reduce' })), { theme: 'night', textSize: 'large', motion: 'reduce' });
  assert.deepEqual(parseAppearance({ theme: 'night', textSize: 'huge', motion: 3 }), { theme: 'night', textSize: 'medium', motion: 'system' });
});

test('read and write fall back to defaults when localStorage throws', () => {
  const dom = new JSDOM('<html></html>', { url: 'https://example.test/' });
  withGlobals(dom, () => {
    const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
    Object.defineProperty(dom.window, 'localStorage', { configurable: true, value: broken });
    assert.deepEqual(readAppearance(), DEFAULT_APPEARANCE);
    assert.doesNotThrow(() => writeAppearance({ theme: 'day', textSize: 'small', motion: 'reduce' }));
  });
});

test('write then read round-trips through localStorage', () => {
  const dom = new JSDOM('<html></html>', { url: 'https://example.test/' });
  withGlobals(dom, () => {
    writeAppearance({ theme: 'day', textSize: 'small', motion: 'reduce' });
    assert.deepEqual(readAppearance(), { theme: 'day', textSize: 'small', motion: 'reduce' });
    assert.ok(dom.window.localStorage.getItem(APPEARANCE_STORAGE_KEY));
  });
});

test('applyAppearanceToDocument sets and removes root attributes, never touching the theme', () => {
  const dom = new JSDOM('<html></html>');
  const root = dom.window.document.documentElement;
  applyAppearanceToDocument({ theme: 'night', textSize: 'large', motion: 'reduce' }, root);
  assert.equal(root.getAttribute('data-text-size'), 'large');
  assert.equal(root.getAttribute('data-motion'), 'reduce');
  assert.equal(root.hasAttribute('data-theme'), false);
  applyAppearanceToDocument({ theme: 'auto', textSize: 'medium', motion: 'system' }, root);
  assert.equal(root.hasAttribute('data-text-size'), false);
  assert.equal(root.hasAttribute('data-motion'), false);
  dom.window.close();
});

test('updateAppearance persists, applies to the document and notifies subscribers', () => {
  const dom = new JSDOM('<html></html>', { url: 'https://example.test/' });
  withGlobals(dom, () => {
    getAppearance();
    let calls = 0;
    const off = subscribeAppearance(() => { calls += 1; });
    updateAppearance({ textSize: 'large' });
    assert.equal(calls, 1);
    assert.equal(getAppearance().textSize, 'large');
    assert.equal(dom.window.document.documentElement.getAttribute('data-text-size'), 'large');
    assert.equal(parseAppearance(dom.window.localStorage.getItem(APPEARANCE_STORAGE_KEY)).textSize, 'large');
    updateAppearance({ textSize: 'large' });
    assert.equal(calls, 1);
    off();
    updateAppearance({ textSize: 'medium' });
    assert.equal(calls, 1);
    updateAppearance({ textSize: 'medium' });
  });
});

test('prefersReducedMotion is true when the root asks for reduced motion', () => {
  const dom = new JSDOM('<html></html>');
  withGlobals(dom, () => {
    Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: () => ({ matches: false }) });
    assert.equal(prefersReducedMotion(), false);
    dom.window.document.documentElement.setAttribute('data-motion', 'reduce');
    assert.equal(prefersReducedMotion(), true);
  });
});

test('theme.css defines text-size tokens and a data-motion reduce block', () => {
  const css = readFileSync(new URL('../src/theme.css', import.meta.url), 'utf8');
  assert.match(css, /--text-scale: 1;/);
  assert.match(css, /--body-min: calc\(15px \* var\(--text-scale\)\);/);
  assert.match(css, /:root\[data-text-size="small"\] \{ --text-scale: 0.92; \}/);
  assert.match(css, /:root\[data-text-size="large"\] \{ --text-scale: 1.15; \}/);
  assert.match(css, /:root\[data-motion="reduce"\] \{ --dur-fast: 1ms; --dur: 1ms; --dur-slow: 1ms; --rise: 0px; --spring-soft-dur: 1ms; --spring-settle-dur: 1ms; --spring-pop-dur: 1ms; \}/);
});

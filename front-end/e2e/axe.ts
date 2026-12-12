import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** Every axe rule for WCAG 2.0, 2.1 and 2.2 at levels A and AA. */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** WCAG's text spacing (1.4.12): line height, paragraph, letter and word spacing. */
const TEXT_SPACING = '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }';

/** The app window at 200% zoom, and WCAG's reflow width. */
const REFLOW_SIZES = [
  { name: '200% zoom', width: 640, height: 430 },
  { name: '320 CSS pixels', width: 320, height: 640 },
];

type Violation = Awaited<ReturnType<AxeBuilder['analyze']>>['violations'][number];

function summarize(violation: Violation): string {
  const targets = violation.nodes.map((node) => node.target.join(' ')).join(', ');
  return `${violation.impact ?? 'unknown'} ${violation.id}: ${violation.help} [${targets}] ${violation.helpUrl}`;
}

function fileName(state: string): string {
  return state.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Scans the whole page against WCAG 2.2 A and AA and fails on a violation of any impact.
 * Attaches the violations and the checks axe left for manual review to the report.
 */
export async function expectAccessible(page: Page, state: string): Promise<void> {
  const testInfo = test.info();
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = `${results.violations.length} violations, ${results.incomplete.length} need manual review, ${results.passes.length} rules passed`;
  testInfo.annotations.push({ type: `axe: ${state}`, description: summary });
  await testInfo.attach(`axe-${fileName(state)}.json`, {
    body: JSON.stringify({ violations: results.violations, incomplete: results.incomplete }, null, 2),
    contentType: 'application/json',
  });
  expect(results.violations.map(summarize), `WCAG 2.2 A and AA violations in the ${state} state`).toEqual([]);
}

/** Elements whose text runs past their own box, described by tag, class and text. */
function overflowingText(): string[] {
  const found: string[] = [];
  for (const element of document.body.querySelectorAll<HTMLElement>('*')) {
    if (element.closest('.sr-only, svg, iframe, input, textarea, select')) continue;
    const style = getComputedStyle(element);
    if (style.display === 'inline' || element.clientWidth === 0 || ['auto', 'scroll'].includes(style.overflowX)) continue;
    if (element.scrollWidth > element.clientWidth + 1) {
      const classes = typeof element.className === 'string' && element.className ? '.' + element.className.trim().split(/\s+/).join('.') : '';
      found.push(`${element.tagName.toLowerCase()}${classes}: ${(element.textContent ?? '').trim().slice(0, 40)}`);
    }
  }
  return found;
}

/**
 * Checks the page at 200% zoom and at 320 CSS pixels wide, with WCAG's text spacing:
 * no sideways scrolling and no text running out of its box. Puts the viewport back after.
 */
export async function expectReflow(page: Page, state: string): Promise<void> {
  const testInfo = test.info();
  const viewport = page.viewportSize();
  const spacing = await page.addStyleTag({ content: TEXT_SPACING });
  try {
    for (const size of REFLOW_SIZES) {
      await page.setViewportSize(size);
      await testInfo.attach(`reflow-${fileName(state)}-${size.width}.png`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways scrolling in ${state} at ${size.name}`).toBe(true);
      expect(await page.evaluate(overflowingText), `text cut off in ${state} at ${size.name}`).toEqual([]);
    }
  } finally {
    await spacing.evaluate((node) => node.parentNode?.removeChild(node));
    if (viewport) await page.setViewportSize(viewport);
  }
}

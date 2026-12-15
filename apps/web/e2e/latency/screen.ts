import type { Page, WebSocket } from '@playwright/test';
import { copy } from '../../src/copy';
import { markDocument } from '../helpers';

const ASK = 'market-order-book-yes-asks';
export const TIMEOUT_MS = 10_000;

/** Each panel is the visible one in its visitor's tab, including on mobile.
 * Require the browser's real subscription. Missing transport isn't a valid run. */
export async function openPanel(
  page: Page,
  market: { id: string; slug: string },
  view: 'book' | 'trade',
): Promise<WebSocket> {
  const connected = page
    .waitForEvent('websocket', {
      predicate: (socket) => socket.url().includes('EIO='),
      timeout: TIMEOUT_MS,
    })
    .then(async (socket) => {
      await socket.waitForEvent('framesent', {
        predicate: (frame) =>
          String(frame.payload).includes('subscribe') && String(frame.payload).includes(market.id),
        timeout: TIMEOUT_MS,
      });
      return socket;
    });
  const [socket] = await Promise.all([connected, page.goto(`/markets/${market.slug}`)]);
  if (view === 'trade' && (page.viewportSize()?.width ?? 0) < 768) {
    await page
      .getByTestId('market-activity-switch')
      .getByText(copy.marketTradeHistory, { exact: true })
      .click();
  }
  if (view === 'trade')
    await page.getByTestId('market-fills').getByText(copy.marketFillsEmpty).waitFor();
  else await page.getByTestId(`${ASK}-empty`).waitFor();
  await markDocument(page);
  return socket;
}

type Reading = { id: string; at: number };
type Probe = Window & { nextPaint?: Promise<Reading | null> };

/** Arm BEFORE the HTTP request. Sample inside Chromium, independently of the
 * runner's socket and HTTP callbacks. Require the same changed row in two
 * successive animation frames to allow a paint between the observations. */
export async function arm(
  page: Page,
  change: 'add' | 'clear' | 'trade',
  price: number,
  qty: number,
) {
  const panel = change === 'trade' ? 'market-fills' : ASK;
  await page.getByTestId(panel).evaluate((el) => {
    window.scrollBy({
      top: el.getBoundingClientRect().top - window.innerHeight / 3,
      behavior: 'instant',
    });
  });
  const selector =
    change === 'trade'
      ? '[data-testid^="market-fill-"]'
      : `[data-testid="${ASK}-${change === 'clear' ? 'empty' : `level-${String(price)}`}"]`;
  await page.evaluate(
    ({ selector, change, qtyText, timeout }) => {
      const current = () => document.querySelector<HTMLElement>(selector);
      const old = current()?.dataset.testid;
      if (change !== 'trade' && old) throw new Error('Book has not changed');
      const probe = window as Probe;
      probe.nextPaint = new Promise((resolve) => {
        let prior: string | undefined;
        let frame: number;
        const expire = window.setTimeout(() => {
          cancelAnimationFrame(frame);
          resolve(null);
        }, timeout);
        const sample = () => {
          const row = current();
          const id = row?.dataset.testid;
          let seen: string | undefined;
          if (
            row &&
            id &&
            id !== old &&
            document.visibilityState === 'visible' &&
            (change === 'clear' || row.textContent?.includes(qtyText)) &&
            row.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
          ) {
            const box = row.getBoundingClientRect();
            const center = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            );
            if (center && row.contains(center)) seen = id;
          }
          if (seen && seen === prior) {
            clearTimeout(expire);
            resolve({ id: seen, at: Date.now() });
            return;
          }
          prior = seen;
          frame = requestAnimationFrame(sample);
        };
        frame = requestAnimationFrame(sample);
      });
    },
    { selector, change, qtyText: `${String(qty)}${copy.unitContracts}`, timeout: TIMEOUT_MS },
  );
}

export async function painted(page: Page): Promise<Reading> {
  const reading = await page.evaluate(() => (window as Probe).nextPaint);
  if (!reading) throw new Error('The change did not reach a visible row');
  return reading;
}

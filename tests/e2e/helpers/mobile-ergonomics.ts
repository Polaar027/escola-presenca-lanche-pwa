import { expect, type Locator, type Page } from '@playwright/test';

export const VIEWPORTS = {
  MOBILE_PORTRAIT: { width: 390, height: 844 },
  TABLET_TOTEM: { width: 768, height: 1024 },
  DESKTOP: { width: 1280, height: 800 },
} as const;

export type ViewportPreset = keyof typeof VIEWPORTS;

interface OverflowDiagnostics {
  scrollWidth: number;
  innerWidth: number;
  offenders: Array<{
    tag: string;
    testId: string | null;
    right: number;
  }>;
}

export async function assertNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate((): OverflowDiagnostics => {
    const innerWidth = window.innerWidth;
    const scrollWidth = document.documentElement.scrollWidth;
    const offenders: OverflowDiagnostics['offenders'] = [];

    if (scrollWidth > innerWidth) {
      const all = document.querySelectorAll('*');
      for (const el of all) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 0 && rect.right > innerWidth + 1) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            testId: el.getAttribute('data-testid'),
            right: Math.round(rect.right),
          });
          if (offenders.length >= 10) {
            break;
          }
        }
      }
    }

    return { scrollWidth, innerWidth, offenders };
  });

  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}. Offenders: ${JSON.stringify(metrics.offenders)}`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

export async function assertMinTouchTarget(
  locator: Locator,
  minPx = 44,
): Promise<void> {
  const count = await locator.count();
  expect(count).toBeGreaterThan(0);

  if (count === 1) {
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      expect(box.width).toBeGreaterThanOrEqual(minPx);
      expect(box.height).toBeGreaterThanOrEqual(minPx);
    }
    return;
  }

  let measuredVisible = 0;
  for (let i = 0; i < count; i += 1) {
    const el = locator.nth(i);
    if (!(await el.isVisible())) {
      continue;
    }
    const box = await el.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      measuredVisible += 1;
      expect(box.width).toBeGreaterThanOrEqual(minPx);
      expect(box.height).toBeGreaterThanOrEqual(minPx);
    }
  }
  expect(measuredVisible).toBeGreaterThan(0);
}

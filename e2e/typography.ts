import { expect, type Page } from "@playwright/test";

export async function expectAppTypography(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  const report = await page.evaluate(() => {
    const visibleText = [document.body, ...Array.from(document.querySelectorAll<HTMLElement>("body *"))]
      .filter((element) => element.getClientRects().length > 0 && element.textContent?.trim());
    const sizes = visibleText.map((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    return {
      defaultSize: Number.parseFloat(getComputedStyle(document.body).fontSize),
      largestSize: Math.max(...sizes),
      fontFamilies: Array.from(new Set(visibleText.map((element) => getComputedStyle(element).fontFamily))),
      fontLoaded: document.fonts.check('16px "Space Grotesk"', "P2P ă â ê ô ơ ư Độ"),
    };
  });

  expect(report.defaultSize).toBeGreaterThan(0);
  expect(report.largestSize).toBeLessThanOrEqual(report.defaultSize);
  expect(report.fontFamilies.every((family) => family.includes("Space Grotesk"))).toBe(true);
  expect(report.fontLoaded).toBe(true);
}

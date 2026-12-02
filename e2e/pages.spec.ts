import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const artifacts = join(process.cwd(), ".artifacts");

test.beforeAll(async () => {
  await mkdir(artifacts, { recursive: true });
});

test("@pages loads the built workspace and local assets from the GitHub Pages path", async ({ page }) => {
  const localRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin === "http://127.0.0.1:4174") localRequests.push(url.pathname);
  });

  await page.goto("./");
  expect(new URL(page.url()).pathname).toBe("/p2p/");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText("Drop files, text, or links")).toBeVisible();
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/p2p/manifest.webmanifest");
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute("href", "/p2p/p2p-icon.svg");
  const policy = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute("content");
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("object-src 'none'");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");

  const computed = await page.evaluate(() => ({
    fontFamily: getComputedStyle(document.body).fontFamily,
    fontSize: getComputedStyle(document.body).fontSize,
    fontLoaded: document.fonts.check('16px "Space Grotesk"', "P2P ă â ê ô ơ ư Độ"),
  }));
  expect(computed.fontFamily).toContain("Space Grotesk");
  expect(computed.fontSize).toBe("16px");
  expect(computed.fontLoaded).toBe(true);
  expect(localRequests).toContain("/p2p/fonts/SpaceGrotesk%5Bwght%5D.ttf");
  expect(localRequests.every((path) => path === "/p2p/" || path.startsWith("/p2p/"))).toBe(true);

  await page.getByLabel("Choose files to send").setInputFiles({
    name: "pages-build.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("project site path is working"),
  });
  await expect(page.getByText("pages-build.txt")).toBeVisible();
  await page.screenshot({ path: join(artifacts, "p2p-pages.png"), fullPage: true });
});

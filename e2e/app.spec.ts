import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { expectAppTypography } from "./typography";

const artifacts = join(process.cwd(), ".artifacts");

test.beforeAll(async () => {
  await mkdir(artifacts, { recursive: true });
});

test("renders the sharing workspace with the local font and compact type", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await expectAppTypography(page);

  await expect(page.getByText("Drop files, text, or links")).toBeVisible();
  await expect(page.getByRole("button", { name: "Choose files", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Paste" })).toBeVisible();

  const typography = await page.evaluate(() => {
    const styles = Array.from(document.querySelectorAll<HTMLElement>("body *"))
      .filter((element) => element.getClientRects().length > 0 && element.textContent?.trim())
      .map((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    return {
      family: getComputedStyle(document.body).fontFamily,
      textFamilies: Array.from(new Set(Array.from(document.querySelectorAll<HTMLElement>("body *"))
        .filter((element) => element.getClientRects().length > 0 && element.textContent?.trim())
        .map((element) => getComputedStyle(element).fontFamily))),
      baseSize: getComputedStyle(document.body).fontSize,
      maximum: Math.max(...styles),
      localFontLoaded: document.fonts.check('16px "Space Grotesk"', "P2P ă â ê ô ơ ư Độ"),
    };
  });
  expect(typography.family).toContain("Space Grotesk");
  expect(typography.textFamilies.every((family) => family.includes("Space Grotesk"))).toBe(true);
  expect(typography.baseSize).toBe("16px");
  expect(typography.maximum).toBeLessThanOrEqual(16);
  expect(typography.localFontLoaded).toBe(true);
  await page.screenshot({ path: join(artifacts, "p2p-desktop.png"), fullPage: true });

  await page.getByRole("button", { name: "Pair device" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("button", { name: "Create private link" }).click();
  await expect(page.getByRole("img", { name: "Pairing link QR code" })).toBeVisible();
  await expectAppTypography(page);
  const dialogTypography = await page.evaluate(() => {
    const textElements = Array.from(document.querySelectorAll<HTMLElement>("body *"))
      .filter((element) => element.getClientRects().length > 0 && element.textContent?.trim());
    return {
      maximum: Math.max(...textElements.map((element) => Number.parseFloat(getComputedStyle(element).fontSize))),
      families: Array.from(new Set(textElements.map((element) => getComputedStyle(element).fontFamily))),
    };
  });
  expect(dialogTypography.maximum).toBeLessThanOrEqual(16);
  expect(dialogTypography.families.every((family) => family.includes("Space Grotesk"))).toBe(true);
});

test("adds selected files, text and dropped content to the send list", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Choose files to send").setInputFiles([
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("a private note") },
    { name: "second-file.txt", mimeType: "text/plain", buffer: Buffer.from("a second private note") },
  ]);
  await expect(page.getByText("notes.txt")).toBeVisible();
  await expect(page.getByText("second-file.txt")).toBeVisible();

  await page.getByRole("button", { name: "Text or link" }).click();
  await page.getByLabel("Text or link to send").fill("https://example.test/a-private-link");
  await page.getByRole("button", { name: "Add to send list" }).click();
  await expect(page.getByText("Link.txt")).toBeVisible();

  await page.locator(".app-shell").evaluate((shell) => {
    const file = new File(["dropped text"], "dropped.txt", { type: "text/plain" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    shell.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer }));
  });
  await expect(page.getByText("dropped.txt")).toBeVisible();
  await expect(page.locator(".queue-row")).toHaveCount(4);
  await expectAppTypography(page);
});

test("pastes an image only after the user asks", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 2;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create a clipboard image.");
    context.fillStyle = "#315c47";
    context.fillRect(0, 0, 2, 2);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => {
      if (value) resolve(value);
      else reject(new Error("Could not encode the clipboard image."));
    }, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });
  await page.getByRole("button", { name: "Paste" }).click();
  await expect(page.getByText("clipboard-image.png")).toBeVisible();
  await expect(page.locator(".queue-preview")).toBeVisible();
  await expectAppTypography(page);
});

test("fits a touch-sized mobile viewport without horizontal overflow", async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready);
    await expect(page.getByText("Drop files, text, or links")).toBeVisible();
    const widths = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      family: getComputedStyle(document.body).fontFamily,
      fontSize: getComputedStyle(document.body).fontSize,
    }));
    expect(widths.document).toBeLessThanOrEqual(widths.viewport);
    expect(widths.body).toBeLessThanOrEqual(widths.viewport);
    expect(widths.family).toContain("Space Grotesk");
    expect(widths.fontSize).toBe("16px");
    await page.screenshot({ path: join(artifacts, "p2p-mobile.png"), fullPage: true });

    await page.getByRole("button", { name: "Text or link" }).tap();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByLabel("Text or link to send").fill("https://example.test/mobile");
    await page.getByRole("button", { name: "Add to send list" }).tap();
    await expect(page.getByText("Link.txt")).toBeVisible();
    await expectAppTypography(page);
  } finally {
    await context.close();
  }
});

test("keeps the typography hierarchy when the browser default size is increased", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.addStyleTag({ content: "html { font-size: 125% !important; }" });
  await expectAppTypography(page);

  const viewport = await page.evaluate(() => ({
    defaultSize: getComputedStyle(document.body).fontSize,
    width: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
  }));
  expect(viewport.defaultSize).toBe("20px");
  expect(viewport.documentWidth).toBeLessThanOrEqual(viewport.width);
});

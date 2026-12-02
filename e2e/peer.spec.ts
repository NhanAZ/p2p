import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { open, readFile, stat, unlink } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { expectAppTypography } from "./typography";

async function pairDevices(host: Page, peer: Page): Promise<void> {
  await host.goto("/");
  await host.getByRole("button", { name: "Pair device" }).click();
  await host.getByRole("button", { name: "Create private link" }).click();
  const invitation = await host.locator("#invite-url").inputValue();
  await host.getByRole("button", { name: "Close" }).click();

  await peer.goto(invitation);
  await expect.poll(() => peer.evaluate(() => window.location.hash)).toBe("");
  const pending = host.locator(".pending-banner");
  await expect(pending).toContainText("opened the pairing link", { timeout: 60_000 });
  await pending.getByRole("button", { name: "Pair device" }).click();
  await expect(host.locator(".network-note")).toContainText("1 device online", { timeout: 60_000 });
  await expect(peer.locator(".network-note")).toContainText("1 device online", { timeout: 60_000 });
  await expectAppTypography(host);
  await expectAppTypography(peer);
}

async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

async function temporaryFileCount(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle("p2p-transfers", { create: false }).catch(() => undefined);
    if (!directory) return 0;
    const names: string[] = [];
    for await (const name of directory.keys()) names.push(name);
    return names.length;
  });
}

async function startHeapSampling(page: Page): Promise<void> {
  await page.evaluate(() => {
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    const state = window as Window & { p2pHeapSamples?: number[]; p2pHeapTimer?: number };
    if (!memory) return;
    state.p2pHeapSamples = [memory.usedJSHeapSize];
    state.p2pHeapTimer = window.setInterval(() => {
      const current = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
      if (current) state.p2pHeapSamples?.push(current.usedJSHeapSize);
    }, 100);
  });
}

async function stopHeapSampling(page: Page): Promise<{ baseline: number; peak: number } | null> {
  return page.evaluate(() => {
    const state = window as Window & { p2pHeapSamples?: number[]; p2pHeapTimer?: number };
    if (state.p2pHeapTimer) window.clearInterval(state.p2pHeapTimer);
    const samples = state.p2pHeapSamples;
    if (!samples?.length) return null;
    return { baseline: samples[0] ?? 0, peak: Math.max(...samples) };
  });
}

test("@peer does not admit a peer with the wrong invitation secret", async ({ browser }) => {
  test.setTimeout(60_000);
  const hostContext = await browser.newContext();
  const attackerContext = await browser.newContext();
  try {
    const host = await hostContext.newPage();
    await host.goto("/");
    await host.getByRole("button", { name: "Pair device" }).click();
    await host.getByRole("button", { name: "Create private link" }).click();
    const invitation = await host.locator("#invite-url").inputValue();
    await host.getByRole("button", { name: "Close" }).click();

    const wrong = new URL(invitation);
    const pieces = wrong.hash.split(".");
    const secret = pieces[3] ?? "";
    pieces[3] = `${secret.startsWith("A") ? "B" : "A"}${secret.slice(1)}`;
    wrong.hash = pieces.join(".");

    const attacker = await attackerContext.newPage();
    await attacker.goto(wrong.toString());
    await attacker.waitForTimeout(3_000);
    await expect(host.locator(".pending-banner")).toHaveCount(0);

    await host.getByLabel("Choose files to send").setInputFiles({
      name: "unapproved-content.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("must stay here until pairing is approved"),
    });
    await expect(host.locator(".send-options button")).toHaveCount(1);
    await expect(host.locator(".send-options button").first()).toHaveText("Create private link");
    await expect(attacker.locator(".pending-banner")).toHaveCount(0);
    await expectAppTypography(host);
    await expectAppTypography(attacker);
  } finally {
    await attackerContext.close();
    await hostContext.close();
  }
});

test("@peer pairs, transfers files and clipboard content, then reconnects", async ({ browser }) => {
  test.setTimeout(120_000);
  const hostContext = await browser.newContext();
  const peerContext = await browser.newContext();
  await hostContext.grantPermissions(["clipboard-read", "clipboard-write"]);
  await peerContext.grantPermissions(["clipboard-read", "clipboard-write"]);
  try {
    const host = await hostContext.newPage();
    const peer = await peerContext.newPage();
    await pairDevices(host, peer);

    await host.getByLabel("Choose files to send").setInputFiles({
      name: "paired-transfer.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("verified peer payload"),
    });
    await host.locator(".send-options button").first().click();
    const fileTransfer = peer.locator(".transfer-row").filter({ hasText: "paired-transfer.txt" }).last();
    await expect(fileTransfer).toContainText("Received from");
    await expectAppTypography(peer);
    const downloadPromise = peer.waitForEvent("download");
    await fileTransfer.getByRole("link", { name: "Download" }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe("paired-transfer.txt");
    const downloadedPath = await download.path();
    expect(downloadedPath).not.toBeNull();
    expect(await readFile(downloadedPath!, "utf8")).toBe("verified peer payload");

    await host.getByRole("button", { name: "Clear" }).click();
    await host.getByRole("button", { name: "Text or link" }).click();
    await host.getByLabel("Text or link to send").fill("A live text transfer.");
    await host.getByRole("button", { name: "Add to send list" }).click();
    await host.locator(".send-options button").first().click();
    const textTransfer = peer.locator(".transfer-row").filter({ hasText: "Text.txt" }).last();
    await expect(textTransfer).toContainText("A live text transfer.", { timeout: 45_000 });
    await expectAppTypography(peer);
    await textTransfer.getByRole("button", { name: "Copy text" }).click();
    expect(await peer.evaluate(() => navigator.clipboard.readText())).toBe("A live text transfer.");

    await host.getByRole("button", { name: "Clear" }).click();
    await host.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 8;
      canvas.height = 8;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not create an image for the transfer.");
      context.fillStyle = "#315c47";
      context.fillRect(0, 0, 8, 8);
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => {
        if (value) resolve(value);
        else reject(new Error("Could not encode an image for the transfer."));
      }, "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    });
    await host.getByRole("button", { name: "Paste" }).click();
    await expect(host.locator(".queue-preview")).toBeVisible();
    await host.locator(".send-options button").first().click();
    const imageTransfer = peer.locator(".transfer-row").filter({ hasText: "clipboard-image.png" }).last();
    await expect(imageTransfer.locator(".received-image")).toBeVisible({ timeout: 45_000 });
    await expectAppTypography(peer);

    await peer.reload();
    await expect(peer.locator(".network-note")).toContainText("1 device online", { timeout: 60_000 });
  } finally {
    await peerContext.close();
    await hostContext.close();
  }
});

test("@peer cancels cleanly and transfers a file above the memory fallback limit", async ({ browser }) => {
  test.setTimeout(240_000);
  const hostContext = await browser.newContext();
  const peerContext = await browser.newContext();
  try {
    const host = await hostContext.newPage();
    const peer = await peerContext.newPage();
    await pairDevices(host, peer);
    await expect.poll(() => temporaryFileCount(peer), { timeout: 15_000 }).toBe(0);

    const cancelledName = "cancelled-large.bin";
    await host.getByLabel("Choose files to send").setInputFiles({
      name: cancelledName,
      mimeType: "application/octet-stream",
      buffer: Buffer.alloc(32 * 1024 * 1024, 97),
    });
    await host.locator(".send-options button").first().click();
    const outgoing = host.locator(".transfer-row").filter({ hasText: cancelledName });
    await expect(outgoing.getByText(/(?:[1-9]|[1-9]\d)% ·/u)).toBeVisible({ timeout: 30_000 });
    await outgoing.getByRole("button", { name: `Cancel ${cancelledName}` }).click();
    await expect(outgoing).toContainText("Cancelled", { timeout: 10_000 });
    const cancelledIncoming = peer.locator(".transfer-row").filter({ hasText: cancelledName });
    await expect(cancelledIncoming).toContainText("Cancelled", { timeout: 10_000 });
    await expectAppTypography(peer);
    await expect.poll(() => temporaryFileCount(peer), { timeout: 15_000 }).toBe(0);

    await host.getByRole("button", { name: "Clear" }).click();
    const largeSize = 65 * 1024 * 1024;
    const largeFilePath = join(tmpdir(), `p2p-large-${randomUUID()}.bin`);
    const largeFile = await open(largeFilePath, "w");
    await largeFile.truncate(largeSize);
    await largeFile.close();
    const zeroBlock = Buffer.alloc(1024 * 1024);
    const expectedHashState = createHash("sha256");
    for (let offset = 0; offset < largeSize; offset += zeroBlock.byteLength) {
      expectedHashState.update(zeroBlock.subarray(0, Math.min(zeroBlock.byteLength, largeSize - offset)));
    }
    const expectedHash = expectedHashState.digest("hex");

    try {
      await startHeapSampling(peer);
      await host.getByLabel("Choose files to send").setInputFiles(largeFilePath);
      await host.locator(".send-options button").first().click();
      const largeFileName = basename(largeFilePath);
      const largeIncoming = peer.locator(".transfer-row").filter({ hasText: largeFileName });
      await expect(largeIncoming.getByRole("link", { name: "Download" })).toBeVisible({ timeout: 90_000 });
      await expectAppTypography(peer);
      await expect.poll(() => temporaryFileCount(peer), { timeout: 10_000 }).toBe(1);
      const largeDownload = peer.waitForEvent("download");
      await largeIncoming.getByRole("link", { name: "Download" }).click();
      const downloadedLargeFile = await largeDownload;
      const downloadedLargePath = await downloadedLargeFile.path();
      expect(downloadedLargePath).not.toBeNull();
      expect((await stat(downloadedLargePath!)).size).toBe(largeSize);
      expect(await hashFile(downloadedLargePath!)).toBe(expectedHash);
      const heap = await stopHeapSampling(peer);
      if (heap) {
        const peakGrowth = Math.max(0, heap.peak - heap.baseline);
        console.info(`Chromium renderer JavaScript heap growth during a 65 MiB receive: ${(peakGrowth / 1024 ** 2).toFixed(1)} MiB`);
        expect(peakGrowth).toBeLessThan(48 * 1024 ** 2);
      }

      await largeIncoming.getByRole("button", { name: `Dismiss ${largeFileName}` }).click();
      await expect.poll(() => temporaryFileCount(peer), { timeout: 10_000 }).toBe(0);
    } finally {
      await unlink(largeFilePath).catch(() => undefined);
    }
  } finally {
    await peerContext.close();
    await hostContext.close();
  }
});

test("@peer shares with an unpaired person, asks before receiving, and retries", async ({ browser }) => {
  test.setTimeout(120_000);
  const hostContext = await browser.newContext();
  const strangerContext = await browser.newContext({ userAgent: "P2P stranger" });
  try {
    const host = await hostContext.newPage();
    await host.goto("/");
    await host.getByLabel("Choose files to send").setInputFiles({
      name: "retry-share.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("accepted after an explicit retry"),
    });
    await host.getByRole("button", { name: "Create private link", exact: true }).click();
    const shareLink = await host.locator("#invite-url").inputValue();
    await host.getByRole("button", { name: "Close" }).click();

    const stranger = await strangerContext.newPage();
    await stranger.goto(shareLink);
    const sharePending = host.locator(".pending-banner").filter({ hasText: "opened the share link" });
    await expect(sharePending).toBeVisible({ timeout: 60_000 });
    await expectAppTypography(host);
    await expect(host.locator(".send-options button").filter({ hasText: "This device" })).toHaveCount(0);
    await sharePending.getByRole("button", { name: "Allow once" }).click();
    await expect(stranger.locator(".invite-banner")).toContainText("Connected. Transfers need approval.");
    await expectAppTypography(host);
    await expectAppTypography(stranger);

    await host.locator(".send-options button").filter({ hasText: "This device" }).click();
    const firstOffer = stranger.locator(".transfer-row").filter({ hasText: "retry-share.txt" }).last();
    await expect(firstOffer).toContainText("Waiting for approval", { timeout: 30_000 });
    await expectAppTypography(stranger);
    await firstOffer.getByRole("button", { name: "Decline" }).click();
    const failedShare = host.locator(".transfer-row").filter({ hasText: "retry-share.txt" }).last();
    await expect(failedShare).toContainText("Declined on this device.", { timeout: 10_000 });
    await failedShare.getByRole("button", { name: "Retry", exact: true }).click();

    const retriedOffer = stranger.locator(".transfer-row")
      .filter({ hasText: "retry-share.txt" })
      .filter({ hasText: "Waiting for approval" });
    await expect(retriedOffer).toHaveCount(1, { timeout: 30_000 });
    await retriedOffer.getByRole("button", { name: "Accept" }).click();
    const completedOffer = stranger.locator(".transfer-row")
      .filter({ hasText: "retry-share.txt" })
      .filter({ hasText: "Received from" });
    await expect(completedOffer).toHaveCount(1, { timeout: 30_000 });
    await expectAppTypography(stranger);
    const retryDownload = stranger.waitForEvent("download");
    await completedOffer.getByRole("link", { name: "Download" }).click();
    const shareDownload = await retryDownload;
    const shareDownloadPath = await shareDownload.path();
    expect(shareDownload.suggestedFilename()).toBe("retry-share.txt");
    expect(shareDownloadPath).not.toBeNull();
    expect(await readFile(shareDownloadPath!, "utf8")).toBe("accepted after an explicit retry");
    await host.getByRole("button", { name: "End invite" }).click();
  } finally {
    await strangerContext.close().catch(() => undefined);
    await hostContext.close().catch(() => undefined);
  }
});

import { describe, expect, it } from "vitest";
import { createTextItem, formatBytes, isHttpUrl, isPreviewableImage } from "@/lib/content";

describe("shared content", () => {
  it("classifies only complete HTTP and HTTPS URLs as links", () => {
    expect(isHttpUrl("https://example.test/path?q=1")).toBe(true);
    expect(isHttpUrl("http://example.test")).toBe(true);
    expect(isHttpUrl("javascript:alert(1)")).toBe(false);
    expect(createTextItem("https://example.test").kind).toBe("url");
  });

  it("keeps pasted text as plain text and limits its size", () => {
    const item = createTextItem("<script>alert(1)</script>");
    expect(item.kind).toBe("text");
    expect(item.blob.type).toBe("text/plain");
    expect(() => createTextItem("x".repeat(1024 * 1024 + 1))).toThrow("1 MiB");
  });

  it("formats common file sizes and limits previews to passive image types", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(isPreviewableImage("image/png")).toBe(true);
    expect(isPreviewableImage("image/svg+xml")).toBe(false);
  });
});

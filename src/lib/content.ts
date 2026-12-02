import type { ContentKind, OutgoingItem } from "@/lib/network";

export const MAX_QUEUE_ITEMS = 20;
export const MAX_TEXT_BYTES = 1024 * 1024;

export function createFileItem(file: File): OutgoingItem {
  const mimeType = file.type || "application/octet-stream";
  return {
    id: crypto.randomUUID(),
    name: file.name || "shared-file",
    mimeType,
    kind: "file",
    blob: file,
    ...(isPreviewableImage(mimeType) ? { previewUrl: URL.createObjectURL(file) } : {}),
  };
}

export function createTextItem(value: string): OutgoingItem {
  const text = value.trim();
  if (!text) throw new Error("Enter some text or a link first.");
  const byteLength = new TextEncoder().encode(text).byteLength;
  if (byteLength > MAX_TEXT_BYTES) throw new Error("Text can be up to 1 MiB.");
  const kind: ContentKind = isHttpUrl(text) ? "url" : "text";
  return {
    id: crypto.randomUUID(),
    name: kind === "url" ? "Link.txt" : "Text.txt",
    mimeType: "text/plain",
    kind,
    blob: new Blob([text], { type: "text/plain" }),
  };
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

export function formatBytes(byteLength: number): string {
  if (byteLength < 1024) return `${byteLength} B`;
  if (byteLength < 1024 ** 2) return `${(byteLength / 1024).toFixed(1)} KB`;
  if (byteLength < 1024 ** 3) return `${(byteLength / 1024 ** 2).toFixed(1)} MB`;
  return `${(byteLength / 1024 ** 3).toFixed(2)} GB`;
}

export function isPreviewableImage(mimeType: string): boolean {
  return /^image\/(png|jpeg|gif|webp|avif|bmp)$/iu.test(mimeType);
}

export function readPastedFiles(clipboard: DataTransfer): File[] {
  const items = Array.from(clipboard.items);
  const files = items
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  return files.length ? files : Array.from(clipboard.files);
}

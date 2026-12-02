export const CHUNK_SIZE = 256 * 1024;
export const MAX_TRANSFER_BYTES = 20 * 1024 ** 3;
export const MAX_IN_MEMORY_BYTES = 64 * 1024 ** 2;

export type ReceiveSink = {
  write: (chunk: Uint8Array) => Promise<void>;
  finish: () => Promise<File>;
  abort: () => Promise<void>;
  remove: () => Promise<void>;
};

type TemporaryDirectory = FileSystemDirectoryHandle;
let directoryPromise: Promise<TemporaryDirectory> | undefined;

function opfsDirectoryGetter(): (() => Promise<FileSystemDirectoryHandle>) | undefined {
  return (navigator.storage as unknown as { getDirectory?: () => Promise<FileSystemDirectoryHandle> }).getDirectory;
}

function getTemporaryDirectory(): Promise<TemporaryDirectory> {
  if (!directoryPromise) {
    const getDirectory = opfsDirectoryGetter();
    if (!getDirectory) return Promise.reject(new Error("Temporary file storage is not available in this browser."));
    directoryPromise = getDirectory.call(navigator.storage).then((root) =>
      root.getDirectoryHandle("p2p-transfers", { create: true }),
    );
  }
  return directoryPromise;
}

async function lockTemporaryFile(name: string): Promise<() => void> {
  const manager = navigator.locks;
  if (!manager) return () => undefined;
  let releaseLifetime: (() => void) | undefined;
  let resolveAcquired: ((release: () => void) => void) | undefined;
  let rejectAcquired: ((error: unknown) => void) | undefined;
  const acquired = new Promise<() => void>((resolve, reject) => {
    resolveAcquired = resolve;
    rejectAcquired = reject;
  });
  const lifetime = new Promise<void>((resolve) => {
    releaseLifetime = resolve;
  });

  void manager.request(`p2p-transfer:${name}`, { mode: "exclusive" }, async (lock) => {
    if (!lock) throw new Error("Could not lock temporary transfer storage.");
    resolveAcquired?.(() => releaseLifetime?.());
    await lifetime;
  }).catch((error: unknown) => rejectAcquired?.(error));

  return acquired;
}

export async function clearTemporaryFiles(): Promise<void> {
  const getDirectory = opfsDirectoryGetter();
  if (!getDirectory || !navigator.locks) return;
  try {
    const directory = await getTemporaryDirectory();
    for await (const [name] of directory.entries()) {
      if (!name.endsWith(".part")) continue;
      await navigator.locks.request(`p2p-transfer:${name}`, { mode: "exclusive", ifAvailable: true }, async (lock) => {
        if (lock) await directory.removeEntry(name, { recursive: true }).catch(() => undefined);
      });
    }
  } catch {
    // Temporary file cleanup is best effort. Storage errors surface when a transfer starts.
  }
}

export async function createReceiveSink(
  transferId: string,
  fileName: string,
  mimeType: string,
  byteLength: number,
): Promise<ReceiveSink> {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > MAX_TRANSFER_BYTES) {
    throw new Error("This file is larger than the supported transfer limit.");
  }

  if (opfsDirectoryGetter()) {
    const storageName = `${transferId}.part`;
    const releaseLock = await lockTemporaryFile(storageName);
    try {
      const estimate = await navigator.storage.estimate();
      if (estimate.quota !== undefined && estimate.usage !== undefined) {
        const available = Math.max(0, estimate.quota - estimate.usage);
        if (byteLength > available) throw new Error("There is not enough temporary storage for this file.");
      }

      const directory = await getTemporaryDirectory();
      const handle = await directory.getFileHandle(storageName, { create: true });
      const writable = await handle.createWritable({ keepExistingData: false });
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        releaseLock();
      };
      return {
        write: async (chunk) => {
          const copy = new Uint8Array(chunk.byteLength);
          copy.set(chunk);
          await writable.write(copy.buffer as ArrayBuffer);
        },
        finish: async () => {
          await writable.close();
          const file = new File([await handle.getFile()], fileName, { type: mimeType, lastModified: Date.now() });
          return file;
        },
        abort: async () => {
          try {
            await writable.abort().catch(() => undefined);
            await directory.removeEntry(storageName).catch(() => undefined);
          } finally {
            release();
          }
        },
        remove: async () => {
          try {
            await directory.removeEntry(storageName).catch(() => undefined);
          } finally {
            release();
          }
        },
      };
    } catch (error) {
      releaseLock();
      throw error;
    }
  }

  if (byteLength > MAX_IN_MEMORY_BYTES) {
    throw new Error("This browser cannot save files over 64 MiB without using memory.");
  }

  const parts: ArrayBuffer[] = [];
  let totalBytes = 0;
  let finished = false;
  return {
    write: async (chunk) => {
      if (finished) throw new Error("The temporary file is already closed.");
      const copy = chunk.slice();
      parts.push(copy.buffer as ArrayBuffer);
      totalBytes += copy.byteLength;
      if (totalBytes > byteLength) throw new Error("The received file exceeded its declared size.");
    },
    finish: async () => {
      if (finished) throw new Error("The temporary file is already closed.");
      if (totalBytes !== byteLength) throw new Error("The received file was incomplete.");
      finished = true;
      return new File(parts, fileName, { type: mimeType, lastModified: Date.now() });
    },
    abort: async () => {
      finished = true;
      parts.length = 0;
      totalBytes = 0;
    },
    remove: async () => {
      parts.length = 0;
      totalBytes = 0;
    },
  };
}

export async function sha256Base64Url(bytes: Uint8Array): Promise<string> {
  const copy = bytes.slice();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy.buffer as ArrayBuffer));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

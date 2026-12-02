export type PairedDevice = {
  userId: string;
  name: string;
  roomId: string;
  password: string;
  hostId: string;
  createdAt: number;
};

type Profile = { id: "profile"; name: string };

const DATABASE_NAME = "p2p-local";
const DATABASE_VERSION = 1;
let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("devices")) {
        database.createObjectStore("devices", { keyPath: "userId" });
      }
      if (!database.objectStoreNames.contains("profile")) {
        database.createObjectStore("profile", { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local storage."));
    request.onblocked = () => reject(new Error("Close another P2P tab to update local storage."));
  });

  return databasePromise;
}

function complete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Local storage update was cancelled."));
    transaction.onerror = () => reject(transaction.error ?? new Error("Local storage update failed."));
  });
}

export async function loadPairedDevices(): Promise<PairedDevice[]> {
  const database = await openDatabase();
  const transaction = database.transaction("devices", "readonly");
  const done = complete(transaction);
  const devices = await new Promise<PairedDevice[]>((resolve, reject) => {
    const request = transaction.objectStore("devices").getAll() as IDBRequest<PairedDevice[]>;
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not read paired devices."));
  });
  await done;
  return devices.filter(isPairedDevice);
}

export async function savePairedDevice(device: PairedDevice): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction("devices", "readwrite");
  transaction.objectStore("devices").put(device);
  await complete(transaction);
}

export async function deletePairedDevice(userId: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction("devices", "readwrite");
  transaction.objectStore("devices").delete(userId);
  await complete(transaction);
}

export async function getDeviceName(): Promise<string> {
  const database = await openDatabase();
  const transaction = database.transaction("profile", "readonly");
  const done = complete(transaction);
  const profile = await new Promise<Profile | undefined>((resolve, reject) => {
    const request = transaction.objectStore("profile").get("profile") as IDBRequest<Profile | undefined>;
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not read device settings."));
  });
  await done;

  if (profile?.name) return profile.name;
  const name = defaultDeviceName();
  await setDeviceName(name);
  return name;
}

export async function setDeviceName(name: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction("profile", "readwrite");
  transaction.objectStore("profile").put({ id: "profile", name: sanitizeDeviceName(name) } satisfies Profile);
  await complete(transaction);
}

function isPairedDevice(value: unknown): value is PairedDevice {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.userId === "string"
    && typeof record.name === "string"
    && typeof record.roomId === "string"
    && typeof record.password === "string"
    && typeof record.hostId === "string"
    && typeof record.createdAt === "number";
}

export function sanitizeDeviceName(name: string): string {
  const clean = name.replace(/\p{Cc}/gu, "").trim().slice(0, 40);
  return clean || "P2P device";
}

function defaultDeviceName(): string {
  const agent = navigator.userAgent;
  if (/iPhone/iu.test(agent)) return "iPhone";
  if (/iPad/iu.test(agent)) return "iPad";
  if (/Android/iu.test(agent)) return "Android device";
  if (/Macintosh|Mac OS/iu.test(agent)) return "Mac";
  if (/Windows/iu.test(agent)) return "Windows PC";
  return "This device";
}

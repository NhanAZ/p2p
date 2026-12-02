export const APP_ID = "github.com/NhanAZ/p2p";

export type InviteKind = "pair" | "share";

export type Invite = {
  kind: InviteKind;
  roomId: string;
  password: string;
  hostId: string;
};

export type PairCredentials = {
  roomId: string;
  password: string;
};

const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const PASSWORD_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const USER_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

function randomBase64Url(byteLength: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export function createPairCredentials(): PairCredentials {
  return { roomId: randomBase64Url(16), password: randomBase64Url(32) };
}

export function createInvite(kind: InviteKind, hostId: string): Invite {
  if (!USER_ID_PATTERN.test(hostId)) throw new Error("Invalid device identity.");
  const credentials = createPairCredentials();
  return { kind, ...credentials, hostId };
}

export function encodeInvite(invite: Invite): string {
  return `#p2p=1.${invite.kind}.${invite.roomId}.${invite.password}.${invite.hostId}`;
}

export function createInviteUrl(baseUrl: string, invite: Invite): string {
  const url = new URL(baseUrl);
  url.hash = encodeInvite(invite).slice(1);
  return url.toString();
}

export function parseInviteHash(hash: string): Invite | null {
  const match = /^#p2p=1\.(pair|share)\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9]{22})$/u.exec(hash);
  if (!match) return null;

  const [, kind, roomId, password, hostId] = match;
  if (!kind || !roomId || !password || !hostId) return null;
  if (!ROOM_ID_PATTERN.test(roomId) || !PASSWORD_PATTERN.test(password) || !USER_ID_PATTERN.test(hostId)) return null;

  return { kind: kind as InviteKind, roomId, password, hostId };
}

export function isValidPairCredentials(roomId: string, password: string): boolean {
  return ROOM_ID_PATTERN.test(roomId) && PASSWORD_PATTERN.test(password);
}

export function isValidUserId(value: string): boolean {
  return USER_ID_PATTERN.test(value);
}

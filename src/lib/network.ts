import { joinRoom, type MessageAction, type Room, type RoomError } from "trystero";
import { CHUNK_SIZE, MAX_TRANSFER_BYTES, clearTemporaryFiles, createReceiveSink, sha256Base64Url, type ReceiveSink } from "@/lib/temporary-file";
import {
  APP_ID,
  createInviteUrl,
  createPairCredentials,
  isValidPairCredentials,
  isValidUserId,
  type Invite,
  type InviteKind,
} from "@/lib/pairing";
import {
  deletePairedDevice,
  getDeviceName,
  loadPairedDevices,
  sanitizeDeviceName,
  savePairedDevice,
  type PairedDevice,
} from "@/lib/storage";

export type ContentKind = "file" | "text" | "url";

export type OutgoingItem = {
  id: string;
  name: string;
  mimeType: string;
  kind: ContentKind;
  blob: Blob;
  previewUrl?: string;
};

export type TransferPhase = "waiting" | "sending" | "receiving" | "complete" | "failed" | "cancelled";

export type TransferView = {
  id: string;
  direction: "sent" | "received";
  sessionId: string;
  userId: string;
  peerName: string;
  name: string;
  mimeType: string;
  kind: ContentKind;
  byteLength: number;
  progress: number;
  phase: TransferPhase;
  trusted: boolean;
  contentUrl?: string;
  textContent?: string;
  error?: string;
  file?: OutgoingItem;
};

export type DeviceView = {
  userId: string;
  name: string;
  online: boolean;
};

export type PendingPeer = {
  sessionId: string;
  userId: string;
  name: string;
  kind: InviteKind;
};

export type TargetView = {
  sessionId: string;
  userId: string;
  name: string;
  paired: boolean;
};

export type InviteView = {
  sessionId: string;
  kind: InviteKind;
  role: "host" | "guest";
  url?: string;
  peerOnline: boolean;
  authorized: boolean;
  peerName?: string;
};

export type NetworkSnapshot = {
  started: boolean;
  online: boolean;
  deviceName: string;
  devices: DeviceView[];
  pending: PendingPeer[];
  targets: TargetView[];
  transfers: TransferView[];
  invites: InviteView[];
  issue?: string;
};

type ControlMessage =
  | { type: "hello"; name: string }
  | { type: "pair-approved"; roomId: string; password: string; hostId: string; hostName: string }
  | { type: "pair-confirm" }
  | { type: "pair-switch" }
  | { type: "pair-switch-ack" }
  | { type: "share-approved" }
  | { type: "offer"; id: string; name: string; mimeType: string; kind: ContentKind; byteLength: number }
  | { type: "offer-accepted"; id: string }
  | { type: "offer-rejected"; id: string; reason: string }
  | { type: "chunk-ack"; id: string; index: number }
  | { type: "finish"; id: string }
  | { type: "finish-ack"; id: string }
  | { type: "cancel"; id: string }
  | { type: "transfer-error"; id: string; reason: string };

type ChunkMetadata = { id: string; index: number; hash: string };

type RoomSession = {
  sessionId: string;
  roomId: string;
  password: string;
  kind: InviteKind;
  room: Room;
  control: MessageAction<ControlMessage>;
  chunks: MessageAction<Uint8Array>;
  selfId: string;
  hostId: string;
  inviteRole: "host" | "guest" | null;
  invitedUserId?: string;
  pairName?: string;
  peerIds: Set<string>;
  authorized: Set<string>;
  names: Map<string, string>;
  listeners: Array<() => void>;
  transitioning: boolean;
};

type IncomingOffer = {
  sessionId: string;
  userId: string;
  message: Extract<ControlMessage, { type: "offer" }>;
  sink?: ReceiveSink;
  nextIndex: number;
  receivedBytes: number;
};

type Waiter = {
  resolve: (message: ControlMessage) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  abort?: () => void;
};

const WAITING_OFFER_TIMEOUT = 120_000;
const ACK_TIMEOUT = 45_000;
const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isControlMessage(value: unknown): value is ControlMessage {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "hello": return typeof value.name === "string" && value.name.length <= 80;
    case "pair-approved": return typeof value.roomId === "string" && typeof value.password === "string"
      && typeof value.hostId === "string" && typeof value.hostName === "string" && value.hostName.length <= 80;
    case "pair-confirm":
    case "pair-switch":
    case "pair-switch-ack":
    case "share-approved": return true;
    case "offer": return typeof value.id === "string" && typeof value.name === "string"
      && typeof value.mimeType === "string" && (value.kind === "file" || value.kind === "text" || value.kind === "url")
      && typeof value.byteLength === "number";
    case "offer-accepted":
    case "finish":
    case "finish-ack":
    case "cancel": return typeof value.id === "string";
    case "offer-rejected":
    case "transfer-error": return typeof value.id === "string" && typeof value.reason === "string";
    case "chunk-ack": return typeof value.id === "string" && typeof value.index === "number";
    default: return false;
  }
}

function isChunkMetadata(value: unknown): value is ChunkMetadata {
  return isRecord(value)
    && typeof value.id === "string" && /^[0-9a-f-]{36}$/iu.test(value.id)
    && Number.isSafeInteger(value.index)
    && typeof value.hash === "string" && /^[A-Za-z0-9_-]{43}$/u.test(value.hash);
}

function safeFileName(value: string): string {
  const cleaned = value.replace(/[\\/]/gu, "_").replace(/\p{Cc}/gu, "").trim().slice(0, 180);
  return cleaned || "shared-file";
}

function safeMimeType(value: string): string {
  if (value.length > 120 || !/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/u.test(value)) {
    return "application/octet-stream";
  }
  return value.toLowerCase();
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "The transfer could not be completed.";
}

function urlBase(): string {
  return new URL(import.meta.env.BASE_URL, window.location.origin).toString();
}

export class P2PClient {
  private readonly listeners = new Set<() => void>();
  private readonly sessions = new Map<string, RoomSession>();
  private readonly pairs = new Map<string, PairedDevice>();
  private readonly incoming = new Map<string, IncomingOffer>();
  private readonly transfers = new Map<string, TransferView>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly waiters = new Map<string, Waiter>();
  private readonly inviteUrls = new Map<string, string>();
  private startPromise: Promise<void> | undefined;
  private deviceName = "This device";
  private browserOnline = typeof navigator === "undefined" || navigator.onLine;
  private issue: string | undefined;
  private snapshot: NetworkSnapshot = {
    started: false,
    online: true,
    deviceName: "This device",
    devices: [],
    pending: [],
    targets: [],
    transfers: [],
    invites: [],
  };

  getSnapshot = (): NetworkSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  start(invite?: Invite): Promise<void> {
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.initialize(invite);
    return this.startPromise;
  }

  async createInvite(kind: InviteKind): Promise<string> {
    await this.start();
    const credentials = createPairCredentials();
    const session = await this.openSession({
      kind,
      ...credentials,
      inviteRole: "host",
      hostId: "",
    });
    const invite: Invite = { kind, ...credentials, hostId: session.selfId };
    session.hostId = session.selfId;
    const url = createInviteUrl(urlBase(), invite);
    this.inviteUrls.set(session.sessionId, url);
    this.publish();
    return session.sessionId;
  }

  async approvePeer(sessionId: string, userId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.inviteRole !== "host" || !session.peerIds.has(userId) || session.transitioning) return;
    if (session.names.get(userId) === undefined) return;

    if (session.kind === "share") {
      session.authorized.add(userId);
      await session.control.send({ type: "share-approved" }, { target: userId });
      this.publish();
      return;
    }

    const newCredentials = createPairCredentials();
    const pairing: PairedDevice = {
      userId,
      name: session.names.get(userId) ?? "P2P device",
      ...newCredentials,
      hostId: session.selfId,
      createdAt: Date.now(),
    };
    session.transitioning = true;
    await savePairedDevice(pairing);
    this.pairs.set(userId, pairing);
    this.publish();

    try {
      const confirmed = this.waitFor(`pair-confirm:${sessionId}:${userId}`, ACK_TIMEOUT);
      await session.control.send({
        type: "pair-approved",
        roomId: newCredentials.roomId,
        password: newCredentials.password,
        hostId: session.selfId,
        hostName: this.deviceName,
      }, { target: userId });
      await confirmed;

      const switched = this.waitFor(`pair-switch-ack:${sessionId}:${userId}`, ACK_TIMEOUT);
      await session.control.send({ type: "pair-switch" }, { target: userId });
      await switched;
      await this.leaveSession(session);
      await this.openPairedSession(pairing);
    } catch (error) {
      session.transitioning = false;
      this.pairs.delete(userId);
      await deletePairedDevice(userId);
      this.issue = errorMessage(error);
      this.publish();
    }
  }

  async endInvite(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session || session.inviteRole === null) return;
    this.inviteUrls.delete(sessionId);
    await this.leaveSession(session);
    this.publish();
  }

  async forgetDevice(userId: string): Promise<void> {
    this.pairs.delete(userId);
    await deletePairedDevice(userId);
    const session = [...this.sessions.values()].find((candidate) => candidate.invitedUserId === userId);
    if (session) await this.leaveSession(session);
    this.publish();
  }

  async sendItems(items: OutgoingItem[], target: TargetView): Promise<void> {
    const session = this.sessions.get(target.sessionId);
    if (!session || !session.peerIds.has(target.userId) || !session.authorized.has(target.userId)) {
      this.issue = "That device is no longer connected.";
      this.publish();
      return;
    }

    this.issue = undefined;
    for (const item of items) {
      if (!session.peerIds.has(target.userId)) break;
      await this.sendOne(session, target.userId, target.name, item);
    }
  }

  async acceptIncoming(transferId: string): Promise<void> {
    const offer = this.incoming.get(transferId);
    if (!offer || offer.sink || !this.isAuthorized(offer.sessionId, offer.userId)) return;
    const { message } = offer;

    try {
      offer.sink = await createReceiveSink(transferId, message.name, message.mimeType, message.byteLength);
      const transfer = this.transfers.get(transferId);
      if (transfer) this.transfers.set(transferId, { ...transfer, phase: "receiving", progress: 0 });
      this.publish();
      const session = this.sessions.get(offer.sessionId);
      await session?.control.send({ type: "offer-accepted", id: transferId }, { target: offer.userId });
    } catch (error) {
      await this.rejectIncoming(transferId, errorMessage(error));
    }
  }

  async rejectIncoming(transferId: string, reason = "Declined on this device."): Promise<void> {
    const offer = this.incoming.get(transferId);
    if (!offer) return;
    const transfer = this.transfers.get(transferId);
    if (transfer) this.transfers.set(transferId, { ...transfer, phase: "cancelled", error: reason });
    this.incoming.delete(transferId);
    await offer.sink?.abort();
    const session = this.sessions.get(offer.sessionId);
    await session?.control.send({ type: "offer-rejected", id: transferId, reason }, { target: offer.userId }).catch(() => undefined);
    this.publish();
  }

  cancelTransfer(transferId: string): void {
    const transfer = this.transfers.get(transferId);
    if (!transfer) return;
    const controller = this.controllers.get(transferId);
    if (controller) {
      controller.abort();
      void this.sessions.get(transfer.sessionId)?.control.send({ type: "cancel", id: transferId }, { target: transfer.userId });
    } else {
      const incoming = this.incoming.get(transferId);
      if (incoming?.sink) {
        void this.sessions.get(incoming.sessionId)?.control.send({ type: "cancel", id: transferId }, { target: incoming.userId });
        void this.cancelIncomingFromPeer(transferId);
      } else {
        void this.rejectIncoming(transferId, "Cancelled on this device.");
      }
    }
  }

  async retryTransfer(transferId: string): Promise<void> {
    const transfer = this.transfers.get(transferId);
    if (!transfer?.file) return;
    const target: TargetView = {
      sessionId: transfer.sessionId,
      userId: transfer.userId,
      name: transfer.peerName,
      paired: transfer.trusted,
    };
    await this.sendItems([transfer.file], target);
  }

  async dismissTransfer(transferId: string): Promise<void> {
    const transfer = this.transfers.get(transferId);
    if (!transfer) return;
    if (transfer.contentUrl) URL.revokeObjectURL(transfer.contentUrl);
    const incoming = this.incoming.get(transferId);
    await incoming?.sink?.remove();
    this.incoming.delete(transferId);
    this.transfers.delete(transferId);
    this.publish();
  }

  clearIssue(): void {
    this.issue = undefined;
    this.publish();
  }

  private async initialize(invite?: Invite): Promise<void> {
    this.deviceName = await getDeviceName();
    const paired = await loadPairedDevices();
    for (const device of paired) this.pairs.set(device.userId, device);
    this.publish();
    void clearTemporaryFiles();

    window.addEventListener("online", this.handleBrowserOnline);
    window.addEventListener("offline", this.handleBrowserOffline);
    await Promise.all(paired.map((device) => this.openPairedSession(device)));
    if (invite) {
      await this.openSession({
        kind: invite.kind,
        roomId: invite.roomId,
        password: invite.password,
        hostId: invite.hostId,
        inviteRole: "guest",
      });
    }
    this.publish();
  }

  private readonly handleBrowserOnline = (): void => {
    this.browserOnline = true;
    this.publish();
  };

  private readonly handleBrowserOffline = (): void => {
    this.browserOnline = false;
    this.publish();
  };

  private async openPairedSession(device: PairedDevice): Promise<RoomSession> {
    return this.openSession({
      kind: "pair",
      roomId: device.roomId,
      password: device.password,
      hostId: device.hostId,
      inviteRole: null,
      invitedUserId: device.userId,
      pairName: device.name,
    });
  }

  private async openSession(options: {
    kind: InviteKind;
    roomId: string;
    password: string;
    hostId: string;
    inviteRole: "host" | "guest" | null;
    invitedUserId?: string;
    pairName?: string;
  }): Promise<RoomSession> {
    if ((options.hostId && !isValidUserId(options.hostId))
      || (options.invitedUserId && !isValidUserId(options.invitedUserId))) {
      throw new Error("A paired device record is invalid. Remove it and pair the device again.");
    }
    const existing = this.sessions.get(options.roomId);
    if (existing) return existing;

    const room = joinRoom({
      appId: APP_ID,
      password: options.password,
      maxUsers: 2,
      identity: "local",
      relayConfig: { redundancy: 5, warnOnRelayFailure: false },
      rtcConfig: { iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }] },
    }, options.roomId);
    const self = await room.getSelf();
    const session: RoomSession = {
      sessionId: options.roomId,
      roomId: options.roomId,
      password: options.password,
      kind: options.kind,
      room,
      control: room.makeAction<ControlMessage>("p2p-control"),
      chunks: room.makeAction<Uint8Array>("p2p-chunk"),
      selfId: self.userId,
      hostId: options.hostId || self.userId,
      inviteRole: options.inviteRole,
      ...(options.invitedUserId ? { invitedUserId: options.invitedUserId } : {}),
      ...(options.pairName ? { pairName: options.pairName } : {}),
      peerIds: new Set(),
      authorized: new Set(),
      names: new Map(),
      listeners: [],
      transitioning: false,
    };
    if (options.invitedUserId) session.authorized.add(options.invitedUserId);
    this.sessions.set(session.sessionId, session);

    session.listeners.push(session.control.onReceive(({ byteLength }) => byteLength <= 64 * 1024));
    session.listeners.push(session.chunks.onReceive(({ byteLength }) => byteLength <= CHUNK_SIZE));
    session.listeners.push(room.onUserJoin(({ userId }) => this.handleUserJoin(session, userId), { replay: true }));
    session.listeners.push(room.onUserLeave(({ userId }) => this.handleUserLeave(session, userId)));
    session.listeners.push(room.onError((error) => this.handleRoomError(session, error)));
    session.listeners.push(session.control.onMessage((message, context) => {
      if (isControlMessage(message)) void this.handleControl(session, context.userId, message);
    }));
    session.listeners.push(session.chunks.onMessage((bytes, context) => {
      void this.handleChunk(session, context.userId, bytes, context.metadata);
    }));
    this.publish();
    return session;
  }

  private handleUserJoin(session: RoomSession, userId: string): void {
    if (userId === session.selfId) return;
    if (session.invitedUserId && userId !== session.invitedUserId) return;
    if (session.inviteRole === "guest" && userId !== session.hostId) return;
    if (session.inviteRole === null && !session.invitedUserId) return;

    session.peerIds.add(userId);
    if (session.invitedUserId === userId) session.authorized.add(userId);
    const currentName = session.names.get(userId) ?? session.pairName ?? "P2P device";
    session.names.set(userId, currentName);
    void session.control.send({ type: "hello", name: this.deviceName }, { target: userId }).catch(() => undefined);
    this.publish();
  }

  private handleUserLeave(session: RoomSession, userId: string): void {
    session.peerIds.delete(userId);
    this.publish();
  }

  private handleRoomError(session: RoomSession, error: RoomError): void {
    if (error.code === "relay-failed") this.issue = "Public signaling relays are unavailable. Try again later.";
    else if (error.code === "peer-connect-failed") this.issue = "A direct connection could not be established on this network.";
    else if (error.code === "room-full") this.issue = "This invite already has two connected devices. Create a new link.";
    else if (error.code === "decrypt-failed" && session.inviteRole === "guest" && session.peerIds.size === 0) {
      this.issue = "This invite is invalid or has expired.";
    }
    this.publish();
  }

  private async handleControl(session: RoomSession, userId: string, message: ControlMessage): Promise<void> {
    if (userId === session.selfId) return;
    if (session.invitedUserId && userId !== session.invitedUserId) return;
    if (session.inviteRole === "guest" && userId !== session.hostId) return;

    if (message.type === "hello") {
      const name = sanitizeDeviceName(message.name);
      session.names.set(userId, name);
      session.peerIds.add(userId);
      if (session.inviteRole === "host" && !session.authorized.has(userId)) this.publish();
      else if (session.invitedUserId === userId) {
        const pair = this.pairs.get(userId);
        if (pair && pair.name !== name) {
          const next = { ...pair, name };
          this.pairs.set(userId, next);
          void savePairedDevice(next);
        }
        this.publish();
      }
      return;
    }

    if (message.type === "pair-approved") {
      if (session.kind !== "pair" || session.inviteRole !== "guest" || message.hostId !== userId
        || !isValidPairCredentials(message.roomId, message.password)) return;
      const pair: PairedDevice = {
        userId,
        name: sanitizeDeviceName(message.hostName),
        roomId: message.roomId,
        password: message.password,
        hostId: userId,
        createdAt: Date.now(),
      };
      await savePairedDevice(pair);
      this.pairs.set(userId, pair);
      session.transitioning = true;
      this.publish();
      await session.control.send({ type: "pair-confirm" }, { target: userId });
      return;
    }

    if (message.type === "pair-confirm") {
      if (session.kind === "pair" && session.inviteRole === "host" && session.peerIds.has(userId)) {
        this.resolveWaiter(`pair-confirm:${session.sessionId}:${userId}`, message);
      }
      return;
    }

    if (message.type === "pair-switch") {
      if (session.kind === "pair" && session.inviteRole === "guest" && session.transitioning) {
        const pair = this.pairs.get(userId);
        if (!pair) return;
        await session.control.send({ type: "pair-switch-ack" }, { target: userId });
        window.setTimeout(() => {
          void this.leaveSession(session).then(() => this.openPairedSession(pair));
        }, 180);
      }
      return;
    }

    if (message.type === "pair-switch-ack") {
      if (session.kind === "pair" && session.inviteRole === "host" && session.transitioning) {
        this.resolveWaiter(`pair-switch-ack:${session.sessionId}:${userId}`, message);
      }
      return;
    }

    if (message.type === "share-approved") {
      if (session.kind === "share" && session.inviteRole === "guest" && userId === session.hostId) {
        session.authorized.add(userId);
        this.publish();
      }
      return;
    }

    if (message.type === "offer") {
      if (!this.isAuthorized(session.sessionId, userId) || !this.isValidOffer(message)) return;
      if (this.incoming.has(message.id) || this.transfers.has(message.id)) {
        await session.control.send({ type: "offer-rejected", id: message.id, reason: "This transfer ID was already used." }, { target: userId });
        return;
      }
      const name = safeFileName(message.name);
      const mimeType = safeMimeType(message.mimeType);
      const normalized = { ...message, name, mimeType };
      this.incoming.set(message.id, { sessionId: session.sessionId, userId, message: normalized, nextIndex: 0, receivedBytes: 0 });
      const transfer: TransferView = {
        id: message.id,
        direction: "received",
        sessionId: session.sessionId,
        userId,
        peerName: session.names.get(userId) ?? "P2P device",
        name,
        mimeType,
        kind: message.kind,
        byteLength: message.byteLength,
        progress: 0,
        phase: "waiting",
        trusted: this.pairs.has(userId),
      };
      this.transfers.set(message.id, transfer);
      this.publish();
      if (this.pairs.has(userId)) void this.acceptIncoming(message.id);
      return;
    }

    if (message.type === "offer-accepted") {
      this.resolveWaiter(`offer:${message.id}`, message);
      return;
    }
    if (message.type === "offer-rejected") {
      this.resolveWaiter(`offer:${message.id}`, message);
      return;
    }
    if (message.type === "chunk-ack") {
      this.resolveWaiter(`ack:${message.id}:${message.index}`, message);
      return;
    }
    if (message.type === "finish") {
      await this.finishIncoming(session, userId, message.id);
      return;
    }
    if (message.type === "finish-ack") {
      this.resolveWaiter(`finish:${message.id}`, message);
      return;
    }
    if (message.type === "cancel") {
      await this.cancelIncomingFromPeer(message.id);
      const senderController = this.controllers.get(message.id);
      if (senderController) senderController.abort();
      return;
    }
    if (message.type === "transfer-error") {
      this.rejectWaitersForTransfer(message.id, message.reason);
    }
  }

  private isValidOffer(message: Extract<ControlMessage, { type: "offer" }>): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(message.id)
      && Number.isSafeInteger(message.byteLength)
      && message.byteLength >= 0
      && message.byteLength <= MAX_TRANSFER_BYTES
      && message.name.length <= 512
      && message.mimeType.length <= 120;
  }

  private async handleChunk(session: RoomSession, userId: string, bytes: Uint8Array, metadata: unknown): Promise<void> {
    if (!this.isAuthorized(session.sessionId, userId) || !(bytes instanceof Uint8Array) || !isChunkMetadata(metadata)) return;
    const incoming = this.incoming.get(metadata.id);
    if (!incoming?.sink || incoming.sessionId !== session.sessionId || incoming.userId !== userId) return;
    const { message } = incoming;
    const expectedLength = Math.min(CHUNK_SIZE, message.byteLength - (metadata.index * CHUNK_SIZE));
    if (metadata.index !== incoming.nextIndex || metadata.index < 0 || expectedLength < 0 || bytes.byteLength !== expectedLength) {
      await this.failIncoming(incoming, "The file arrived out of order or with an invalid size.");
      return;
    }

    const expectedHash = await sha256Base64Url(bytes);
    if (expectedHash !== metadata.hash) {
      await this.failIncoming(incoming, "A file chunk failed its integrity check.");
      return;
    }
    if (this.incoming.get(metadata.id) !== incoming) return;

    try {
      await incoming.sink.write(bytes);
      if (this.incoming.get(metadata.id) !== incoming) return;
      incoming.nextIndex += 1;
      incoming.receivedBytes += bytes.byteLength;
      const transfer = this.transfers.get(metadata.id);
      if (transfer) {
        this.transfers.set(metadata.id, {
          ...transfer,
          progress: message.byteLength === 0 ? 1 : incoming.receivedBytes / message.byteLength,
        });
      }
      await session.control.send({ type: "chunk-ack", id: metadata.id, index: metadata.index }, { target: userId });
      this.publish();
    } catch (error) {
      await this.failIncoming(incoming, errorMessage(error));
    }
  }

  private async finishIncoming(session: RoomSession, userId: string, transferId: string): Promise<void> {
    const incoming = this.incoming.get(transferId);
    if (!incoming?.sink || incoming.sessionId !== session.sessionId || incoming.userId !== userId) return;
    const expectedChunks = Math.ceil(incoming.message.byteLength / CHUNK_SIZE);
    if (incoming.nextIndex !== expectedChunks || incoming.receivedBytes !== incoming.message.byteLength) {
      await this.failIncoming(incoming, "The file transfer ended before every byte arrived.");
      return;
    }

    try {
      const file = await incoming.sink.finish();
      if (this.incoming.get(transferId) !== incoming) {
        await incoming.sink.remove();
        return;
      }
      const transfer = this.transfers.get(transferId);
      if (!transfer) return;
      const textContent = transfer.kind !== "file" && file.size <= MAX_TEXT_PREVIEW_BYTES
        ? await file.text()
        : undefined;
      if (this.incoming.get(transferId) !== incoming) {
        await incoming.sink.remove();
        return;
      }
      const contentUrl = URL.createObjectURL(file);
      this.transfers.set(transferId, {
        ...transfer,
        phase: "complete",
        progress: 1,
        contentUrl,
        ...(textContent !== undefined ? { textContent } : {}),
      });
      await session.control.send({ type: "finish-ack", id: transferId }, { target: userId });
      this.publish();
    } catch (error) {
      await this.failIncoming(incoming, errorMessage(error));
    }
  }

  private async failIncoming(incoming: IncomingOffer, reason: string): Promise<void> {
    if (this.incoming.get(incoming.message.id) !== incoming) return;
    await incoming.sink?.abort();
    this.incoming.delete(incoming.message.id);
    const transfer = this.transfers.get(incoming.message.id);
    if (transfer) this.transfers.set(incoming.message.id, { ...transfer, phase: "failed", error: reason });
    const session = this.sessions.get(incoming.sessionId);
    await session?.control.send({ type: "transfer-error", id: incoming.message.id, reason }, { target: incoming.userId }).catch(() => undefined);
    this.publish();
  }

  private async cancelIncomingFromPeer(transferId: string): Promise<void> {
    const incoming = this.incoming.get(transferId);
    if (incoming) {
      this.incoming.delete(transferId);
      await incoming.sink?.abort();
    }
    const transfer = this.transfers.get(transferId);
    if (transfer && (transfer.phase === "waiting" || transfer.phase === "sending" || transfer.phase === "receiving")) {
      this.transfers.set(transferId, { ...transfer, phase: "cancelled", error: "Cancelled." });
    }
    this.publish();
  }

  private async sendOne(session: RoomSession, userId: string, peerName: string, item: OutgoingItem): Promise<void> {
    const id = crypto.randomUUID();
    const controller = new AbortController();
    const transfer: TransferView = {
      id,
      direction: "sent",
      sessionId: session.sessionId,
      userId,
      peerName,
      name: safeFileName(item.name),
      mimeType: safeMimeType(item.mimeType),
      kind: item.kind,
      byteLength: item.blob.size,
      progress: 0,
      phase: "waiting",
      trusted: this.pairs.has(userId),
      file: item,
    };
    this.transfers.set(id, transfer);
    this.controllers.set(id, controller);
    this.publish();

    try {
      const accepted = this.waitFor(`offer:${id}`, WAITING_OFFER_TIMEOUT, controller.signal);
      await session.control.send({
        type: "offer",
        id,
        name: transfer.name,
        mimeType: transfer.mimeType,
        kind: item.kind,
        byteLength: item.blob.size,
      }, { target: userId });
      const response = await accepted;
      if (response.type === "offer-rejected") throw new Error(response.reason || "The transfer was declined.");
      if (response.type !== "offer-accepted") throw new Error("The receiver did not accept this file.");

      this.updateTransfer(id, { phase: "sending" });
      const count = Math.ceil(item.blob.size / CHUNK_SIZE);
      for (let index = 0; index < count; index += 1) {
        if (controller.signal.aborted) throw new Error("Transfer cancelled.");
        const start = index * CHUNK_SIZE;
        const end = Math.min(item.blob.size, start + CHUNK_SIZE);
        const buffer = await item.blob.slice(start, end).arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const hash = await sha256Base64Url(bytes);
        const ack = this.waitFor(`ack:${id}:${index}`, ACK_TIMEOUT, controller.signal);
        await session.chunks.send(bytes, { target: userId, metadata: { id, index, hash } });
        const acknowledgement = await ack;
        if (acknowledgement.type !== "chunk-ack") throw new Error("The receiver could not save a file chunk.");
        this.updateTransfer(id, { progress: end / Math.max(item.blob.size, 1) });
      }

      const finished = this.waitFor(`finish:${id}`, ACK_TIMEOUT, controller.signal);
      await session.control.send({ type: "finish", id }, { target: userId });
      const completion = await finished;
      if (completion.type !== "finish-ack") throw new Error("The receiver could not finish saving the file.");
      this.updateTransfer(id, { phase: "complete", progress: 1 });
    } catch (error) {
      if (controller.signal.aborted) {
        this.updateTransfer(id, { phase: "cancelled", error: "Cancelled." });
      } else {
        this.updateTransfer(id, { phase: "failed", error: errorMessage(error) });
      }
      await session.control.send({ type: "cancel", id }, { target: userId }).catch(() => undefined);
    } finally {
      this.controllers.delete(id);
      this.rejectWaitersForTransfer(id, "Transfer ended.");
      this.publish();
    }
  }

  private waitFor(key: string, timeoutMs: number, signal?: AbortSignal): Promise<ControlMessage> {
    const promise = new Promise<ControlMessage>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.waiters.delete(key);
        reject(new Error("The other device did not respond in time."));
      }, timeoutMs);
      const abort = (): void => {
        clearTimeout(timeout);
        this.waiters.delete(key);
        reject(new Error("Transfer cancelled."));
      };
      if (signal?.aborted) {
        clearTimeout(timeout);
        reject(new Error("Transfer cancelled."));
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
      this.waiters.set(key, {
        resolve: (message) => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          resolve(message);
        },
        reject: (error) => {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
        timeout,
        ...(signal ? { signal, abort } : {}),
      });
    });
    void promise.catch(() => undefined);
    return promise;
  }

  private resolveWaiter(key: string, message: ControlMessage): void {
    const waiter = this.waiters.get(key);
    if (!waiter) return;
    this.waiters.delete(key);
    waiter.resolve(message);
  }

  private rejectWaitersForTransfer(transferId: string, reason: string): void {
    for (const [key, waiter] of this.waiters) {
      if (key.includes(transferId)) {
        this.waiters.delete(key);
        waiter.reject(new Error(reason));
      }
    }
  }

  private isAuthorized(sessionId: string, userId: string): boolean {
    return this.sessions.get(sessionId)?.authorized.has(userId) ?? false;
  }

  private updateTransfer(id: string, update: Partial<TransferView>): void {
    const transfer = this.transfers.get(id);
    if (!transfer) return;
    this.transfers.set(id, { ...transfer, ...update });
    this.publish();
  }

  private async leaveSession(session: RoomSession): Promise<void> {
    if (this.sessions.get(session.sessionId) === session) this.sessions.delete(session.sessionId);
    this.inviteUrls.delete(session.sessionId);
    for (const transfer of this.transfers.values()) {
      if (transfer.sessionId !== session.sessionId) continue;
      this.controllers.get(transfer.id)?.abort();
      const incoming = this.incoming.get(transfer.id);
      if (incoming) {
        await incoming.sink?.abort();
        this.incoming.delete(transfer.id);
      }
      if (transfer.phase === "waiting" || transfer.phase === "sending" || transfer.phase === "receiving") {
        this.transfers.set(transfer.id, { ...transfer, phase: "cancelled", error: "Connection ended." });
      }
    }
    for (const unsubscribe of session.listeners) unsubscribe();
    await session.room.leave();
    this.publish();
  }

  private publish(): void {
    const devices: DeviceView[] = [...this.pairs.values()].map((device) => {
      const session = this.sessions.get(device.roomId);
      return {
        userId: device.userId,
        name: session?.names.get(device.userId) ?? device.name,
        online: session?.peerIds.has(device.userId) ?? false,
      };
    });

    const pending: PendingPeer[] = [];
    const targets: TargetView[] = [];
    const invites: InviteView[] = [];
    for (const session of this.sessions.values()) {
      for (const userId of session.peerIds) {
        const name = session.names.get(userId) ?? session.pairName ?? "P2P device";
        const paired = this.pairs.has(userId) && session.invitedUserId === userId;
        if (session.inviteRole === "host" && !session.authorized.has(userId)) {
          pending.push({ sessionId: session.sessionId, userId, name, kind: session.kind });
        }
        if (session.authorized.has(userId)) targets.push({ sessionId: session.sessionId, userId, name, paired });
      }
      if (session.inviteRole) {
        const peerId = session.inviteRole === "guest" ? session.hostId : [...session.peerIds][0];
        const inviteUrl = this.inviteUrls.get(session.sessionId);
        const peerName = peerId ? session.names.get(peerId) : undefined;
        invites.push({
          sessionId: session.sessionId,
          kind: session.kind,
          role: session.inviteRole,
          ...(inviteUrl ? { url: inviteUrl } : {}),
          peerOnline: peerId ? session.peerIds.has(peerId) : false,
          authorized: peerId ? session.authorized.has(peerId) : false,
          ...(peerName ? { peerName } : {}),
        });
      }
    }

    this.snapshot = {
      started: this.startPromise !== undefined,
      online: this.browserOnline,
      deviceName: this.deviceName,
      devices,
      pending,
      targets,
      transfers: [...this.transfers.values()].sort((a, b) => b.id.localeCompare(a.id)),
      invites,
      ...(this.issue ? { issue: this.issue } : {}),
    };
    for (const listener of this.listeners) listener();
  }
}

let client: P2PClient | undefined;

export function getP2PClient(): P2PClient {
  client ??= new P2PClient();
  return client;
}

export function parseControlMessage(value: unknown): value is ControlMessage {
  return isControlMessage(value);
}

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { DragEvent } from "react";
import {
  Check,
  Clipboard,
  Copy,
  File as FileIcon,
  FileText,
  Image as ImageIcon,
  Link as LinkIcon,
  LoaderCircle,
  Plus,
  Share2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { createFileItem, createTextItem, formatBytes, isHttpUrl, isPreviewableImage, MAX_QUEUE_ITEMS, readPastedFiles } from "@/lib/content";
import { parseInviteHash } from "@/lib/pairing";
import { getP2PClient, type InviteView, type NetworkSnapshot, type OutgoingItem, type PendingPeer, type TransferView } from "@/lib/network";

type DialogView = "devices" | "pair" | "share" | "text" | null;

function useNetwork(): [ReturnType<typeof getP2PClient>, NetworkSnapshot] {
  const client = getP2PClient();
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot, client.getSnapshot);
  return [client, snapshot];
}

function App() {
  const [client, network] = useNetwork();
  const [queue, setQueue] = useState<OutgoingItem[]>([]);
  const [dialog, setDialog] = useState<DialogView>(null);
  const [inviteSessionId, setInviteSessionId] = useState<string>();
  const [draftText, setDraftText] = useState("");
  const [notice, setNotice] = useState(() => {
    const fragment = window.location.hash;
    return fragment.startsWith("#p2p=") && !parseInviteHash(fragment) ? "This private invite link is invalid." : "";
  });
  const [dragging, setDragging] = useState(false);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [busyPeer, setBusyPeer] = useState<string>();
  const [pairMessage, setPairMessage] = useState("");
  const [copyState, setCopyState] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const queueRef = useRef<OutgoingItem[]>([]);

  useEffect(() => {
    const fragment = window.location.hash;
    const invite = parseInviteHash(fragment);
    if (fragment.startsWith("#p2p=")) {
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
    void client.start(invite ?? undefined).catch((error: unknown) => {
      setNotice(error instanceof Error ? error.message : "P2P could not start in this browser.");
    });
  }, [client]);

  const addItems = useCallback((items: OutgoingItem[]) => {
    if (!items.length) return;
    const accepted = items.slice(0, Math.max(0, MAX_QUEUE_ITEMS - queueRef.current.length));
    items.slice(accepted.length).forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
    queueRef.current = [...queueRef.current, ...accepted];
    setQueue(queueRef.current);
    setNotice(accepted.length < items.length ? `The send list can hold up to ${MAX_QUEUE_ITEMS} items.` : "");
  }, []);

  const addFiles = useCallback((files: File[]) => {
    addItems(files.map(createFileItem));
  }, [addItems]);

  const addText = useCallback((text: string) => {
    try {
      addItems([createTextItem(text)]);
      setDraftText("");
      setDialog(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "This text could not be added.");
    }
  }, [addItems]);

  const handleGlobalPaste = useCallback((event: ClipboardEvent) => {
    const target = event.target;
    if (target instanceof HTMLElement
      && (target.isContentEditable || target.matches("input, textarea, [role='textbox']"))) return;
    if (!event.clipboardData) return;
    const files = readPastedFiles(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      addFiles(files);
      return;
    }
    const text = event.clipboardData.getData("text/plain");
    if (text) {
      event.preventDefault();
      addText(text);
    }
  }, [addFiles, addText]);

  useEffect(() => {
    window.addEventListener("paste", handleGlobalPaste);
    return () => window.removeEventListener("paste", handleGlobalPaste);
  }, [handleGlobalPaste]);

  useEffect(() => () => {
    queueRef.current.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
  }, []);

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (event.dataTransfer.files.length) {
      addFiles(Array.from(event.dataTransfer.files));
      return;
    }
    const uri = event.dataTransfer.getData("text/uri-list").split("\n").find((line) => line && !line.startsWith("#"));
    const text = uri || event.dataTransfer.getData("text/plain");
    if (text) addText(text);
  };

  const handlePasteButton = async () => {
    if (!navigator.clipboard) {
      setNotice("Use Ctrl+V or Command+V to paste content here.");
      return;
    }
    try {
      if ("read" in navigator.clipboard) {
        const entries = await navigator.clipboard.read();
        const files: File[] = [];
        let text = "";
        for (const entry of entries) {
          const imageType = entry.types.find((type) => type.startsWith("image/"));
          if (imageType) {
            const image = await entry.getType(imageType);
            const extension = imageType.split("/")[1]?.replace("jpeg", "jpg") ?? "bin";
            files.push(new File([image], `clipboard-image.${extension}`, { type: imageType }));
          } else if (entry.types.includes("text/plain")) {
            const value = await entry.getType("text/plain");
            text ||= await value.text();
          }
        }
        if (files.length) {
          addFiles(files);
          return;
        }
        if (text) {
          addText(text);
          return;
        }
      }
      const text = await navigator.clipboard.readText();
      if (text) addText(text);
      else setNotice("The clipboard does not contain text or an image.");
    } catch {
      try {
        const text = await navigator.clipboard.readText();
        if (text) addText(text);
        else setNotice("Allow clipboard access or paste with Ctrl+V / Command+V.");
      } catch {
        setNotice("Allow clipboard access or paste with Ctrl+V / Command+V.");
      }
    }
  };

  const beginInvite = async (kind: "pair" | "share") => {
    setCreatingInvite(true);
    setPairMessage("");
    setNotice("");
    try {
      const sessionId = await client.createInvite(kind);
      setInviteSessionId(sessionId);
      setDialog(kind);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not create a private link.");
    } finally {
      setCreatingInvite(false);
    }
  };

  const selectedInvite = network.invites.find((invite) => invite.sessionId === inviteSessionId);
  const onlineCount = network.devices.filter((device) => device.online).length;
  const queuedBytes = queue.reduce((total, item) => total + item.blob.size, 0);

  return (
    <div
      className="app-shell"
      onDragEnter={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }
      }}
      onDrop={handleDrop}
    >
      <header className="app-header">
        <a href={import.meta.env.BASE_URL} className="brand" aria-label="P2P home">
          <span className="brand-mark" aria-hidden="true">P</span>
          <span>P2P</span>
        </a>
        <div className="header-actions">
          <span className="network-note" aria-live="polite">
            <span className={`network-dot${onlineCount > 0 ? " is-online" : ""}`} aria-hidden="true" />
            {onlineCount === 1 ? "1 device online" : `${onlineCount} devices online`}
          </span>
          <Button variant="ghost" onClick={() => setDialog("devices")}>
            Devices
          </Button>
          <Button variant="outline" onClick={() => { setDialog("pair"); setInviteSessionId(undefined); }}>
            <Plus aria-hidden="true" /> Pair device
          </Button>
        </div>
      </header>

      <main className="main-area">
        <section className="send-flow" aria-labelledby="send-label">
          {network.issue && (
            <div className="error-banner" role="alert">
              <span>{network.issue}</span>
              <Button variant="ghost" size="icon-sm" aria-label="Dismiss message" onClick={() => client.clearIssue()}>
                <X aria-hidden="true" />
              </Button>
            </div>
          )}
          {notice && (
            <div className="error-banner" role="status">
              <span>{notice}</span>
              <Button variant="ghost" size="icon-sm" aria-label="Dismiss message" onClick={() => setNotice("")}>
                <X aria-hidden="true" />
              </Button>
            </div>
          )}

          {network.invites.filter((invite) => invite.role === "guest").map((invite) => (
            <InviteBanner key={invite.sessionId} invite={invite} onEnd={() => void client.endInvite(invite.sessionId)} />
          ))}

          {network.invites.filter((invite) => invite.role === "host").map((invite) => (
            <div className="invite-banner" key={invite.sessionId}>
              <div className="invite-banner-copy">
                <p className="invite-banner-title">{invite.kind === "pair" ? "Pair link active" : "Share link active"}</p>
                <p className="invite-banner-detail">
                  {invite.peerOnline ? `${invite.peerName ?? "A device"} connected` : "Waiting for a device with the link"}
                </p>
              </div>
              {invite.url && <Button variant="ghost" onClick={() => { setInviteSessionId(invite.sessionId); setDialog(invite.kind); }}>Show link</Button>}
              <Button variant="ghost" size="icon-sm" aria-label="End invite" onClick={() => void client.endInvite(invite.sessionId)}>
                <X aria-hidden="true" />
              </Button>
            </div>
          ))}

          {network.pending.map((peer) => (
            <PendingBanner
              key={`${peer.sessionId}:${peer.userId}`}
              peer={peer}
              busy={busyPeer === peer.userId}
              onApprove={async () => {
                setBusyPeer(peer.userId);
                try {
                  await client.approvePeer(peer.sessionId, peer.userId);
                  if (peer.kind === "pair") setPairMessage(`Paired with ${peer.name}.`);
                } catch (error) {
                  setNotice(error instanceof Error ? error.message : "Could not approve this device.");
                } finally {
                  setBusyPeer(undefined);
                }
              }}
            />
          ))}

          <div className="section-label" id="send-label">
            <span>Send</span>
            <span className="row-detail">{network.deviceName}</span>
          </div>

          <div className={`drop-surface${dragging ? " is-dragging" : ""}`}>
            <span className="drop-glyph" aria-hidden="true"><Upload size={20} strokeWidth={1.7} /></span>
            <p className="drop-title">Drop files, text, or links</p>
            <p className="drop-detail">They stay on this device until you choose where to send.</p>
            <div className="button-row">
              <Button onClick={() => fileInput.current?.click()}>
                <Plus aria-hidden="true" /> Choose files
              </Button>
              <input
                ref={fileInput}
                className="sr-only"
                type="file"
                multiple
                aria-label="Choose files to send"
                onChange={(event) => {
                  addFiles(Array.from(event.currentTarget.files ?? []));
                  event.currentTarget.value = "";
                }}
              />
            </div>
          </div>

          <div className="quiet-actions">
            <Button variant="ghost" onClick={() => void handlePasteButton()}>
              <Clipboard aria-hidden="true" /> Paste
            </Button>
            <Button variant="ghost" onClick={() => setDialog("text")}>
              <FileText aria-hidden="true" /> Text or link
            </Button>
          </div>

          {queue.length > 0 && (
            <section className="queue-section" aria-label="Items ready to send">
              <div className="queue-heading">
                <span>{queue.length} {queue.length === 1 ? "item" : "items"} · {formatBytes(queuedBytes)}</span>
                <Button variant="ghost" onClick={() => {
                  queueRef.current.forEach((item) => { if (item.previewUrl) URL.revokeObjectURL(item.previewUrl); });
                  queueRef.current = [];
                  setQueue([]);
                }}>Clear</Button>
              </div>
              <div className="queue-list">
                {queue.map((item) => (
                  <QueueRow
                    key={item.id}
                    item={item}
                    onRemove={() => {
                      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
                      queueRef.current = queueRef.current.filter((entry) => entry.id !== item.id);
                      setQueue(queueRef.current);
                    }}
                  />
                ))}
              </div>
              <div className="send-options">
                <p className="send-options-label">Send to</p>
                {network.targets.map((target) => (
                  <Button key={`${target.sessionId}:${target.userId}`} onClick={() => void client.sendItems(queue, target)}>
                    <Share2 aria-hidden="true" /> {target.name}
                  </Button>
                ))}
                <Button variant="outline" disabled={creatingInvite || !network.online} onClick={() => void beginInvite("share")}>
                  {creatingInvite ? <LoaderCircle className="spin" aria-hidden="true" /> : <LinkIcon aria-hidden="true" />}
                  Create private link
                </Button>
                {network.targets.length === 0 && (
                  <p className="row-detail">
                    {network.online ? "No approved device is online yet." : "Reconnect to create a private link."}
                  </p>
                )}
              </div>
            </section>
          )}

          {network.transfers.length > 0 && (
            <section className="transfer-section" aria-label="Transfers">
              <div className="transfer-heading"><span>Transfers</span></div>
              <div className="transfer-list">
                {network.transfers.map((transfer) => (
                  <TransferRow
                    key={transfer.id}
                    transfer={transfer}
                    onAccept={() => void client.acceptIncoming(transfer.id)}
                    onReject={() => void client.rejectIncoming(transfer.id)}
                    onCancel={() => client.cancelTransfer(transfer.id)}
                    onRetry={() => void client.retryTransfer(transfer.id)}
                    onDismiss={() => void client.dismissTransfer(transfer.id)}
                    onCopy={async () => {
                      if (!transfer.textContent) return;
                      try {
                        await navigator.clipboard.writeText(transfer.textContent);
                        setNotice("Copied to clipboard.");
                      } catch {
                        setNotice("Clipboard access is unavailable. Select and copy the text instead.");
                      }
                    }}
                  />
                ))}
              </div>
            </section>
          )}
        </section>
      </main>

      <DeviceDialog
        open={dialog === "devices"}
        devices={network.devices}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
        onRemove={(userId) => void client.forgetDevice(userId)}
        onPair={() => { setDialog("pair"); setInviteSessionId(undefined); }}
      />

      <InviteDialog
        open={dialog === "pair" || dialog === "share"}
        kind={dialog === "share" ? "share" : "pair"}
        {...(selectedInvite ? { invite: selectedInvite } : {})}
        creating={creatingInvite}
        pairedMessage={pairMessage}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
        onCreate={() => void beginInvite(dialog === "share" ? "share" : "pair")}
        onEnd={() => {
          if (selectedInvite) void client.endInvite(selectedInvite.sessionId);
          setInviteSessionId(undefined);
          setPairMessage("Invite ended.");
        }}
        copied={copyState}
        onCopy={async () => {
          if (!selectedInvite?.url) return;
          try {
            await navigator.clipboard.writeText(selectedInvite.url);
            setCopyState(true);
            window.setTimeout(() => setCopyState(false), 1600);
          } catch {
            setNotice("Clipboard access is unavailable. Copy the invite link from the field.");
          }
        }}
      />

      <TextDialog
        open={dialog === "text"}
        value={draftText}
        onChange={setDraftText}
        onOpenChange={(open) => { if (!open) setDialog(null); }}
        onAdd={() => addText(draftText)}
      />
    </div>
  );
}

function InviteBanner({ invite, onEnd }: { invite: InviteView; onEnd: () => void }) {
  return (
    <div className="invite-banner" role="status">
      <div className="invite-banner-copy">
        <p className="invite-banner-title">{invite.kind === "pair" ? "Pairing link opened" : "Private link opened"}</p>
        <p className="invite-banner-detail">
          {invite.peerOnline
            ? invite.kind === "pair"
              ? `Waiting for ${invite.peerName ?? "the device"} to approve pairing.`
              : invite.authorized ? "Connected. Transfers need approval." : "Waiting for the link owner to allow this transfer."
            : "Waiting for the other device to connect."}
        </p>
      </div>
      <Button variant="ghost" onClick={onEnd}>Leave</Button>
    </div>
  );
}

function PendingBanner({ peer, busy, onApprove }: { peer: PendingPeer; busy: boolean; onApprove: () => void }) {
  return (
    <div className="pending-banner" role="status">
      <div className="pending-copy">
        <p className="pending-title">{peer.name} opened the {peer.kind === "pair" ? "pairing" : "share"} link</p>
        <p className="pending-detail">
          {peer.kind === "pair" ? "Pair this device to remember it and reconnect later." : "Allow this device once to send or receive content."}
        </p>
      </div>
      <div className="inline-actions">
        <Button disabled={busy} onClick={onApprove}>
          {busy && <LoaderCircle className="spin" aria-hidden="true" />}
          {peer.kind === "pair" ? "Pair device" : "Allow once"}
        </Button>
      </div>
    </div>
  );
}

function DeviceDialog({
  open,
  devices,
  onOpenChange,
  onRemove,
  onPair,
}: {
  open: boolean;
  devices: NetworkSnapshot["devices"];
  onOpenChange: (open: boolean) => void;
  onRemove: (userId: string) => void;
  onPair: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Devices</DialogTitle>
          <DialogDescription>Paired devices reconnect when both have P2P open.</DialogDescription>
        </DialogHeader>
        {devices.length === 0 ? (
          <div className="dialog-body">
            <p className="dialog-copy">No devices paired yet.</p>
            <Button onClick={onPair}><Plus aria-hidden="true" /> Pair a device</Button>
          </div>
        ) : (
          <div className="device-list">
            {devices.map((device) => (
              <div className="device-row" key={device.userId}>
                <span className={`network-dot${device.online ? " is-online" : ""}`} aria-hidden="true" />
                <div className="row-main">
                  <p className="row-name">{device.name}</p>
                  <span className="device-status">{device.online ? "Online" : "Offline"}</span>
                </div>
                <Button variant="ghost" size="icon-sm" aria-label={`Remove ${device.name}`} onClick={() => onRemove(device.userId)}>
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
            ))}
            <div className="dialog-footer-actions">
              <Button variant="outline" onClick={onPair}><Plus aria-hidden="true" /> Pair device</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InviteDialog({
  open,
  kind,
  invite,
  creating,
  pairedMessage,
  onOpenChange,
  onCreate,
  onEnd,
  copied,
  onCopy,
}: {
  open: boolean;
  kind: "pair" | "share";
  invite?: InviteView;
  creating: boolean;
  pairedMessage: string;
  onOpenChange: (open: boolean) => void;
  onCreate: () => void;
  onEnd: () => void;
  copied: boolean;
  onCopy: () => void;
}) {
  const title = kind === "pair" ? "Pair a device" : "Share with someone";
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {kind === "pair"
              ? "Open the link on your other device. Approve it here to remember the pairing."
              : "The link works while this page stays open. The other person must accept each transfer."}
          </DialogDescription>
        </DialogHeader>
        {!invite?.url ? (
          <div className="dialog-body">
            {pairedMessage && <p className="dialog-copy" role="status">{pairedMessage}</p>}
            {invite?.role === "guest" && <p className="dialog-copy">This device is waiting for the link owner.</p>}
            {!pairedMessage && invite?.role !== "guest" && (
              <Button onClick={onCreate} disabled={creating}>
                {creating ? <LoaderCircle className="spin" aria-hidden="true" /> : <LinkIcon aria-hidden="true" />}
                Create private link
              </Button>
            )}
          </div>
        ) : (
          <div className="dialog-body">
            <div className="invite-content">
              <InviteQr url={invite.url} kind={kind} />
              <div>
                <label className="form-label" htmlFor="invite-url">Private invite link</label>
                <Textarea id="invite-url" className="invite-link" readOnly value={invite.url} onFocus={(event) => event.currentTarget.select()} />
                <div className="button-row invite-copy-actions">
                  <Button onClick={onCopy}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}{copied ? "Copied" : "Copy link"}</Button>
                  <span className="row-detail" aria-live="polite">
                    {invite.peerOnline ? `${invite.peerName ?? "Device"} connected` : "Waiting for a device"}
                  </span>
                </div>
              </div>
            </div>
            <div className="dialog-footer-actions">
              <Button variant="ghost" onClick={onEnd}>End link</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function InviteQr({ url, kind }: { url: string; kind: "pair" | "share" }) {
  const [source, setSource] = useState("");
  useEffect(() => {
    let active = true;
    void import("qrcode").then(({ default: QRCode }) => QRCode.toDataURL(url, {
      errorCorrectionLevel: "M",
      margin: 1,
      width: 240,
      color: { dark: "#26332b", light: "#ffffff" },
    })).then((data) => {
      if (active) setSource(data);
    }).catch(() => setSource(""));
    return () => { active = false; };
  }, [url]);

  return source
    ? <img className="invite-qr" src={source} alt={`${kind === "pair" ? "Pairing" : "Sharing"} link QR code`} />
    : <div className="invite-qr" aria-hidden="true" />;
}

function TextDialog({
  open,
  value,
  onChange,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  value: string;
  onChange: (value: string) => void;
  onOpenChange: (open: boolean) => void;
  onAdd: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Text or link</DialogTitle>
          <DialogDescription>Content stays plain text on the other device.</DialogDescription>
        </DialogHeader>
        <div className="dialog-body">
          <label className="sr-only" htmlFor="share-text">Text or link to send</label>
          <Textarea
            id="share-text"
            className="text-composer"
            value={value}
            placeholder="Write or paste something"
            autoFocus
            onChange={(event) => onChange(event.currentTarget.value)}
          />
          <div className="dialog-footer-actions">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button onClick={onAdd}>Add to send list</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function QueueRow({ item, onRemove }: { item: OutgoingItem; onRemove: () => void }) {
  return (
    <div className="queue-row">
      {item.previewUrl ? <img className="queue-preview" src={item.previewUrl} alt="" /> : <FileSymbol kind={item.kind} mimeType={item.mimeType} />}
      <div className="row-main">
        <p className="row-name">{item.name}</p>
        <p className="row-detail">{item.kind === "url" ? "Link" : item.kind === "text" ? "Text" : formatBytes(item.blob.size)}</p>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${item.name} from send list`} onClick={onRemove}>
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

function TransferRow({
  transfer,
  onAccept,
  onReject,
  onCancel,
  onRetry,
  onDismiss,
  onCopy,
}: {
  transfer: TransferView;
  onAccept: () => void;
  onReject: () => void;
  onCancel: () => void;
  onRetry: () => void;
  onDismiss: () => void;
  onCopy: () => void;
}) {
  const receivingImage = transfer.direction === "received" && transfer.phase === "complete"
    && transfer.contentUrl && isPreviewableImage(transfer.mimeType);
  const safeUrl = transfer.kind === "url" && transfer.textContent && isHttpUrl(transfer.textContent.trim())
    ? new URL(transfer.textContent.trim()).toString()
    : undefined;
  const status = transfer.phase === "waiting"
    ? transfer.direction === "received" ? "Waiting for approval" : `Waiting for ${transfer.peerName}`
    : transfer.phase === "sending" || transfer.phase === "receiving"
      ? `${Math.round(transfer.progress * 100)}% · ${formatBytes(Math.round(transfer.byteLength * transfer.progress))} of ${formatBytes(transfer.byteLength)}`
      : transfer.phase === "complete"
        ? transfer.direction === "sent" ? `Sent to ${transfer.peerName}` : `Received from ${transfer.peerName}`
        : transfer.error ?? (transfer.phase === "cancelled" ? "Cancelled" : "Transfer failed");

  return (
    <div className="transfer-row">
      {receivingImage && transfer.contentUrl
        ? <img className="transfer-preview" src={transfer.contentUrl} alt="" />
        : <FileSymbol kind={transfer.kind} mimeType={transfer.mimeType} />}
      <div className="row-main">
        <p className="row-name">{transfer.name}</p>
        <p className="row-detail">{status}</p>
        {(transfer.phase === "sending" || transfer.phase === "receiving") && (
          <Progress className="transfer-progress" value={transfer.progress * 100} aria-label={`Transfer progress for ${transfer.name}`} />
        )}
        {transfer.phase === "waiting" && transfer.direction === "received" && (
          <div className="inline-actions received-actions">
            <Button size="sm" onClick={onAccept}>Accept</Button>
            <Button size="sm" variant="ghost" onClick={onReject}>Decline</Button>
          </div>
        )}
        {receivingImage && transfer.contentUrl && (
          <div className="received-content"><img className="received-image" src={transfer.contentUrl} alt={transfer.name} /></div>
        )}
        {transfer.phase === "complete" && transfer.direction === "received" && transfer.textContent !== undefined && (
          <div className="received-content">
            <pre>{transfer.textContent}</pre>
            {safeUrl && <a className="received-url" href={safeUrl} target="_blank" rel="noreferrer">Open link</a>}
          </div>
        )}
        {transfer.phase === "complete" && transfer.direction === "received" && (
          <div className="inline-actions received-actions">
            {transfer.contentUrl && <a className="download-link" href={transfer.contentUrl} download={transfer.name}>Download</a>}
            {transfer.textContent !== undefined && <Button size="sm" variant="ghost" onClick={onCopy}><Copy aria-hidden="true" /> Copy text</Button>}
          </div>
        )}
      </div>
      <div className="transfer-actions">
        {(transfer.phase === "sending" || transfer.phase === "receiving" || transfer.phase === "waiting") && (
          <Button variant="ghost" size="icon-sm" aria-label={`Cancel ${transfer.name}`} onClick={onCancel}><X aria-hidden="true" /></Button>
        )}
        {transfer.phase === "failed" && transfer.direction === "sent" && (
          <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
        )}
        {(transfer.phase === "complete" || transfer.phase === "failed" || transfer.phase === "cancelled") && (
          <Button variant="ghost" size="icon-sm" aria-label={`Dismiss ${transfer.name}`} onClick={onDismiss}><X aria-hidden="true" /></Button>
        )}
      </div>
    </div>
  );
}

function FileSymbol({ kind, mimeType }: { kind: OutgoingItem["kind"]; mimeType: string }) {
  const Icon = kind === "url" ? LinkIcon : kind === "text" ? FileText : mimeType.startsWith("image/") ? ImageIcon : FileIcon;
  return <span className="file-symbol" aria-hidden="true"><Icon size={18} strokeWidth={1.6} /></span>;
}

export default App;

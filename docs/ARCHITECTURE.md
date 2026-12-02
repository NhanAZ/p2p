# Architecture

P2P is a static Vite application for GitHub Pages. React and TypeScript own the interface, Trystero manages room discovery and WebRTC setup, Web Crypto verifies transfer chunks, and IndexedDB stores remembered device pairings. The PWA caches the static shell. None of these services stores files for later delivery.

## Connection setup

Trystero's public Nostr signaling relays exchange discovery and encrypted WebRTC negotiation messages. The room ID and a random 256-bit secret are carried in the invitation URL fragment. The browser removes the fragment after parsing it. Trystero establishes an encrypted DataChannel for content. P2P configures Cloudflare's public STUN service and no TURN service.

STUN helps peers discover a direct route through NAT. It does not relay file content. Some corporate firewalls, carrier networks, VPNs, and restrictive NAT combinations require TURN and will fail here. There is no paid fallback. The UI reports connection failure rather than storing or delivering content later.

## Pairing and sharing

Trystero provides a stable browser identity. A new peer entering a pairing room is visible as pending. The owner must approve it. The two browsers then create a fresh, private room and credentials for future reconnection. Both sides store the credentials in IndexedDB. When both browsers are open, they reconnect to that room and can send to the remembered identity without a new pairing prompt.

A one-time share room has separate random credentials and ends when its owner closes it. The owner approves a new peer. That peer must approve each incoming transfer. Previously paired peers are authenticated by their Trystero identity and can accept incoming transfers automatically.

## Transfer path

Files and text are sent over the WebRTC DataChannel. The sender reads a file in 256 KiB chunks. The receiver writes each chunk to the Origin Private File System when available, checks its SHA-256 digest, and acknowledges it before the next chunk. This bounds the in-flight buffer and provides actual acknowledged-byte progress. A failed or cancelled transfer closes and removes its partial file. A browser without OPFS can receive files up to 64 MiB using memory. The declared maximum transfer size is 20 GiB, subject to browser quotas and device limits.

Text is limited to 1 MiB. URLs are accepted only with HTTP or HTTPS schemes. Received files are offered as downloads and are never executed. Image previews are limited to passive raster image types.

Temporary OPFS files remain available while the completed transfer is visible and are removed when it is dismissed or cancelled. Startup cleanup uses Web Locks to skip files held by an active transfer in another tab. Browsers without Web Locks leave crash leftovers in temporary storage until the browser removes them or site data is cleared. Paired device credentials remain until the user forgets that device or clears site storage.

## Local checks and future work

The standard CI suite runs type checking, linting, unit tests, deterministic local browser tests, and a production preview at the GitHub Pages `/p2p/` path. The `npm run test:peer` check depends on public relays and direct network conditions, so it is a separate live check rather than a required hosted CI gate.

Manual signaling is not part of the primary workflow. Copying SDP and ICE candidates between browsers adds a large, fragile setup flow, can expose network candidate details, and still cannot guarantee connectivity through restrictive networks. It can be reconsidered if testing shows a clear need for a user-operated fallback.

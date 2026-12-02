# P2P

P2P sends files, images, text, and links directly between browsers. It has no accounts and does not store shared content on a server.

## Run locally

Use Node.js 24 and npm.

```sh
npm ci
npm run dev
```

The app is built for static hosting at `https://nhanaz.github.io/p2p/`. GitHub Pages deployment runs from the `master` branch after the checks pass.

## Use it

- Drop files, choose files, paste content, or add text and links.
- Pair personal devices once with a private link or QR code. P2P remembers the pairing in browser storage and reconnects when both devices are open.
- Create a private sharing link for a one-time connection. The link owner approves the peer before sending, and the recipient approves unknown transfers.
- Cancel or retry transfers. Completed files can be downloaded, images previewed, and received text copied.

P2P needs an internet connection for discovery and connection setup. It uses public Nostr relays through Trystero and Cloudflare's public STUN service to find direct WebRTC paths. File contents travel over an encrypted WebRTC DataChannel between peers. The app does not use TURN relays, so some networks cannot connect. It does not promise offline delivery or universal connectivity.

The invitation secret is in the URL fragment. P2P removes it from the address after reading it, but anyone who receives the full link can attempt to join while its owner is waiting. Share links only with people you intend to connect.

## Development checks

```sh
npm run typecheck
npm run lint
npm test
npm run test:e2e
npm run test:pages
```

`npm run test:peer` runs a browser-to-browser check using public signaling infrastructure. It depends on the current availability of public relays and network connectivity.

See [Architecture](docs/ARCHITECTURE.md), [Security](docs/SECURITY.md), [Design](docs/DESIGN.md), and [Writing](docs/WRITING.md) for implementation details and project constraints.

P2P is open source under the MIT license.

# Project instructions

P2P is a static, privacy-focused peer-to-peer sharing tool. Read the relevant files in `docs/` before changing its design, copy, network protocol, security behavior, or deployment.

## Product constraints

- Keep the app immediately useful for transferring files, images, text, links, and clipboard content. Do not turn it into a landing page, dashboard, or messaging app.
- Keep the frontend static. Do not add accounts, server-side file storage, analytics, paid services, TURN, or dependencies that require credentials or can create bills.
- WebRTC transfers must remain encrypted and direct. Never automatically send private content to a new or unverified peer. Preserve approval for unknown peers and incoming transfers.
- Keep pairing secrets, invitation contents, and transferred content out of logs and analytics. Use only browser storage required for paired devices and temporary transfer files.
- Preserve the restrictive Content Security Policy in `index.html` when changing assets or network endpoints. Do not add inline scripts or third-party frontend hosts.
- Preserve graceful errors when public signaling or direct network connectivity fails. Never imply offline delivery or guaranteed connectivity.
- Keep text safe. Render received text as text, validate transfer metadata, and do not execute or render received files as HTML.
- Keep GitHub Pages project paths working at `/p2p/`.

## Visual and writing constraints

- Use only the self-hosted Space Grotesk font family. Do not add external font requests or a second family.
- Keep the authored interface default at 16px and never use authored text larger than 16px. Establish hierarchy through spacing, placement, grouping, color, and weight.
- Preserve readable scaling, keyboard access, focus visibility, touch targets, reduced motion, and mobile layouts.
- Keep the light neutral visual design restrained. Do not add decorative cards, gradients, dark mode by default, marketing language, or interface elements without a user need.
- Use concise, direct prose. Do not use Unicode em dashes or en dashes, semicolons, or curly quotation marks in authored English prose.

## Engineering

- Keep TypeScript strict. Prefer small dependencies and application-specific components only where needed.
- Read the relevant source and current official documentation before changing networking, cryptography, browser APIs, or deployment behavior.
- Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run test:e2e` when changes affect their boundaries. Run `npm run test:peer` only when verifying live peer behavior, and report its public-infrastructure limits.
- Distinguish automated browser checks from physical mobile, cross-network, and hosted GitHub Pages behavior.
- Update the applicable docs when architecture or security behavior changes.

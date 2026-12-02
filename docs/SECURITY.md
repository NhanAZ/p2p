# Security and privacy

## Protection provided

- WebRTC DataChannels use the browser's encrypted WebRTC transport. File contents do not pass through Trystero signaling relays or GitHub Pages.
- Trystero supplies cryptographic browser identities and password-protected rooms. Pairing invitations bind the expected host identity. The app uses cryptographically secure random room IDs and 256-bit invitation secrets.
- Unknown peers cannot receive content until the invitation owner approves them. An unknown recipient must approve each incoming transfer. The app does not send queued content automatically to an unverified peer.
- Every file chunk has a SHA-256 digest checked by the receiver before it is written. Transfer metadata and file names are validated, transfer size is bounded, and received content is rendered as text or a download rather than executable HTML.
- Clipboard access happens only after a paste event or the explicit Paste action. There are no analytics, ads, or tracking scripts in the app.

## Data stored in the browser

P2P stores paired device IDs, names, room IDs, and room passwords in IndexedDB so the devices can reconnect. These app-owned credentials are not encrypted at rest by P2P. Trystero stores the browser's cryptographic identity in IndexedDB. A person or malicious script with same-origin access can read app-owned pairing credentials. Clearing site data removes the local pairing state.

Received files are written to temporary OPFS storage when available and removed when the transfer is dismissed or cancelled. On startup, the app removes orphan files when the browser supports Web Locks. Browser crashes can leave partial data until cleanup runs. Completed downloads are controlled by the browser and user. P2P does not retain transfer history or deliver content while a device is closed.

The static document sets a Content Security Policy that limits scripts, fonts, images, workers, and network connections. It also sets a no-referrer policy. Inline styles are permitted for component presentation. HTTP response headers are controlled by the static hosting provider.

## Invitation links

An invitation URL is a bearer secret. Anyone who gets the complete URL can try to enter its temporary room while it is open. P2P places the invitation data in the URL fragment, which is not sent in the initial HTTP request, and removes it from browser history after reading it. Avoid posting invitations publicly. Ending the invitation closes its room.

## Network visibility and limits

Public signaling relays can observe connection metadata such as IP addresses, room-topic activity, and timing. They do not receive file contents. Cloudflare's public STUN service observes its network request and address-mapping information. A successful direct WebRTC connection exposes network address candidates to the other peer, which can reveal local or public IP addresses.

P2P uses public infrastructure with availability and usage policies controlled by other operators. Relays or STUN may be unavailable or rate-limited. P2P has no TURN service, paid relay, offline queue, or universal connectivity guarantee. Some networks will not connect.

The static frontend and its dependencies must be trusted because same-origin JavaScript can access browser data available to the app. HTTPS hosting protects delivery in transit, but it does not protect against a compromised host, browser, extension, operating system, or device. Review dependency and deployment changes before release.

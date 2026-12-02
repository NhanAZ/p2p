# Design

P2P is a working transfer surface. Opening it puts file selection, paste, and drop within immediate reach. Device pairing and link sharing appear when the user needs them.

## Visual rules

- Use the self-hosted Space Grotesk variable font for all authored text, including dialogs, progress labels, controls, and notices.
- Use 16px as the default and largest authored size. Smaller sizes are for secondary details only. Do not shrink the default text to fit a viewport.
- Create hierarchy with placement, spacing, alignment, grouping, restrained color, and regular or medium weight.
- Keep a light neutral canvas with a restrained green accent. Do not use gradients, glow, glass effects, a default dark theme, or decoration without a product function.
- Avoid nested cards, redundant headings, promotional text, and ornamental status indicators.
- Keep motion subtle and honor `prefers-reduced-motion`.

## Interaction rules

- Keep drop, file selection, paste, and the text composer immediately available.
- Read the clipboard only after an explicit paste action or a real paste event.
- Pairing and sharing are distinct. Pairing establishes remembered device access. A share link is temporary and still requires the owner to approve the peer.
- Show status only when it comes from the network or a real transfer event. Progress is acknowledged bytes, not an estimate based only on elapsed time.
- Keep dialogs keyboard-accessible with visible focus and clear close controls. Ensure the mobile layout has no horizontal overflow.
- Received text remains selectable text. Preview only passive raster image types and expose completed files as downloads.

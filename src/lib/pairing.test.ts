import { describe, expect, it } from "vitest";
import { createInvite, createInviteUrl, parseInviteHash } from "@/lib/pairing";

const hostId = "Abcdef1234567890Ghijkl";

describe("private invite links", () => {
  it("generates an unpredictable fragment and parses it again", () => {
    const invite = createInvite("share", hostId);
    const hash = `#${createInviteUrl("https://example.test/p2p/", invite).split("#")[1]}`;

    expect(hash).not.toContain("?");
    expect(parseInviteHash(hash)).toEqual(invite);
  });

  it("rejects malformed or truncated links", () => {
    expect(parseInviteHash("#p2p=1.share.short.short.short")).toBeNull();
    expect(parseInviteHash("#p2p=1.unknown.short.short.short")).toBeNull();
  });

  it("keeps separate links independent", () => {
    const first = createInvite("pair", hostId);
    const second = createInvite("pair", hostId);

    expect(first.roomId).not.toBe(second.roomId);
    expect(first.password).not.toBe(second.password);
  });
});

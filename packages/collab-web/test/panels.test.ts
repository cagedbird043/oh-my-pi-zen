/** Which slash commands the web client answers with a panel, and what the transcript shows after a rewind. */
import { describe, expect, it } from "bun:test";
import type { HostFrame, SessionEntry } from "@oh-my-pi/pi-wire";
import { GuestClient } from "../src/lib/client";
import { panelFor, withPanelCommands } from "../src/lib/panels";
import { completeSlash } from "../src/lib/slash-complete";

const LINK = `localhost:1/r/${"a".repeat(22)}#${"A".repeat(43)}`;

function entry(id: string, parentId: string | null): SessionEntry {
	return {
		type: "message",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:00.000Z",
		message: { role: "user", content: id, timestamp: 0 },
	} as SessionEntry;
}

function state(leafId?: string | null): Extract<HostFrame, { t: "state" }>["state"] {
	return { isStreaming: false, queuedMessageCount: 0, cwd: "/", participants: [], leafId };
}

function joined(entries: SessionEntry[], leafId?: string | null, snapshotStart = 0): GuestClient {
	const client = new GuestClient(LINK, "guest");
	client.applyFrameForTest({
		t: "welcome",
		proto: 3,
		header: { type: "session", id: "s", timestamp: "", cwd: "/" },
		state: state(leafId),
		agents: [],
		entryCount: entries.length + snapshotStart,
		snapshotStart,
		queries: true,
	});
	client.applyFrameForTest({ t: "snapshot-chunk", entries, final: true });
	return client;
}

const shown = (client: GuestClient): string[] => client.getSnapshot().entries.map(({ id }) => id);

describe("panelFor", () => {
	it("opens a panel for picker commands and leaves their argument forms to the host", () => {
		expect(panelFor("/model")).toEqual({ kind: "model", question: undefined });
		expect(panelFor("/model openai/gpt")).toBeUndefined();
		expect(panelFor("/resume 01abc")).toBeUndefined();
		expect(panelFor("/btw why\nthis?")).toEqual({ kind: "btw", question: "why\nthis?" });
		expect(panelFor("/constructor")).toBeUndefined();
		expect(panelFor("see /tree")).toBeUndefined();
	});

	it("offers panel commands in the palette once, next to the host's own", () => {
		const commands = withPanelCommands([{ name: "model", description: "host text", source: "builtin" }]);
		expect(completeSlash("/model", commands).items.map(item => item.description)).toContain("host text");
		expect(commands.filter(({ name }) => name === "model")).toHaveLength(1);
		expect(completeSlash("/tree", commands).items[0]?.insert).toBe("/tree");
	});
});

describe("branch shown to a guest", () => {
	const fork = [entry("a", null), entry("b", "a"), entry("c", "b"), entry("d", "a")];

	it("shows only the branch the host is on", () => {
		expect(shown(joined(fork, "d"))).toEqual(["a", "d"]);
		expect(shown(joined(fork, null))).toEqual([]);
	});

	it("shows everything for a host that does not name its leaf", () => {
		expect(shown(joined(fork))).toEqual(["a", "b", "c", "d"]);
	});

	it("follows a rewind and the branch that grows from it", () => {
		const client = joined(fork, "d");
		client.applyFrameForTest({ t: "state", state: state("b") });
		expect(shown(client)).toEqual(["a", "b"]);
		client.applyFrameForTest({ t: "entry", entry: entry("e", "b") });
		client.applyFrameForTest({ t: "entry", entry: Object.assign(entry("side", "a"), { activeLeafId: "e" }) });
		expect(shown(client)).toEqual(["a", "b", "e"]);
	});

	it("ends with the next room's link when the host moves the guest on", () => {
		const client = joined(fork, "d");
		client.applyFrameForTest({ t: "bye", reason: "switched", next: "room" });
		client.applyFrameForTest({ t: "bye", reason: "switched" });
		expect(client.getSnapshot()).toMatchObject({ phase: "ended", movedTo: "room" });
	});
});

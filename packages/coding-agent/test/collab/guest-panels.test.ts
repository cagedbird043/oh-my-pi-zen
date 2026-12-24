/** What a guest's model, history, settings and side-question panels get from the host, and what they are refused. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { CollabHost } from "@oh-my-pi/pi-coding-agent/collab/host";
import { reportHostFeedback } from "@oh-my-pi/pi-coding-agent/collab/command-feedback";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import { resetSettingsForTest, Settings, settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import type { CollabQuery, CollabQueryKind, CollabQueryMap } from "@oh-my-pi/pi-wire";
import { hostContext, joinWelcomed, type RawGuest, runDeferred, startHost } from "../helpers/tcodingagen21";
import { installInMemoryRelay, uninstallInMemoryRelay } from "./helpers/in-memory-relay";

const message = (id: string, parentId: string | null, role: string, text: string) => ({
	entry: { type: "message", id, parentId, message: { role, content: [{ type: "text", text }] } },
	children: [] as unknown[],
});

let host: CollabHost;
let guest: RawGuest;
let sideTurn: { signal?: AbortSignal; history?: readonly unknown[] } | undefined;

async function ask<K extends CollabQueryKind>(
	kind: K,
	request: CollabQueryMap[K]["request"],
	from = guest,
): Promise<{ result?: CollabQueryMap[K]["result"]; error?: string }> {
	from.send({ t: "query", reqId: 1, query: { kind, ...request } as CollabQuery });
	const { result, error } = await from.until("query-result");
	return { result: result as CollabQueryMap[K]["result"] | undefined, error };
}

beforeAll(() => {
	installInMemoryRelay();
});
beforeEach(async () => {
	resetSettingsForTest();
	await Settings.init({ inMemory: true });
	sideTurn = undefined;
	const root = message("ask", null, "user", "first\n  request");
	const left = message("old", "ask", "assistant", "left behind");
	const kept = message("new", "ask", "assistant", "kept");
	// A usage record beside the reply is no branch of the conversation.
	root.children.push(left, kept, { entry: { type: "model_usage", id: "usage", parentId: "ask" }, children: [] });
	host = await startHost(
		hostContext({
			sessionManager: { getTree: () => [root], getBranch: () => [root.entry, kept.entry] },
			session: {
				model: { provider: "p", id: "m", api: "a" },
				runEphemeralTurn: async (options: {
					onTextDelta(text: string): void;
					signal: AbortSignal;
					history: readonly unknown[];
					promptText: string;
				}) => {
					sideTurn = options;
					options.onTextDelta("par");
					if (options.promptText.includes("forever")) {
						await new Promise((_, reject) =>
							options.signal.addEventListener("abort", () => reject(new Error("aborted"))),
						);
					}
					return { replyText: "partial no more" };
				},
			},
			rewindForGuest: async (entryId: string) => {
				if (entryId === "gone") reportHostFeedback("error", "Entry gone not found");
				return { draft: `draft of ${entryId}`, images: [] };
			},
		}),
	);
	guest = await joinWelcomed(host.link);
});
afterEach(async () => {
	await runDeferred();
	resetSettingsForTest();
});
afterAll(uninstallInMemoryRelay);

describe("collab guest panels", () => {
	it("answers none of them on a read-only link", async () => {
		const viewer = await joinWelcomed(host.viewLink);
		for (const kind of ["models", "sessions", "tree", "settings"] as const) {
			expect(await ask(kind, {}, viewer)).toEqual({ result: undefined, error: "This link is read-only." });
		}
		expect((await ask("rewind", { entryId: "ask" }, viewer)).error).toBe("This link is read-only.");
		expect((await ask("set-setting", { path: "hideThinkingBlock", value: true }, viewer)).error).toContain(
			"read-only",
		);
	});

	it("lists history with left-behind branches indented before the line that went on", async () => {
		expect((await ask("tree", {})).result?.rows).toEqual([
			{ id: "ask", kind: "user", text: "first request", depth: 0, active: true },
			{ id: "old", kind: "assistant", text: "left behind", depth: 1, active: false },
			{ id: "new", kind: "assistant", text: "kept", depth: 0, active: true },
		]);
	});

	it("returns a rewound request as a draft, and the host's reason when it cannot move", async () => {
		expect((await ask("rewind", { entryId: "ask" })).result?.draft).toBe("draft of ask");
		expect(await ask("rewind", { entryId: "gone" })).toEqual({ result: undefined, error: "Entry gone not found" });
	});

	it("never lists a credential and refuses to write one", async () => {
		const { result } = await ask("settings", {});
		const secrets = result!.settings.filter(({ path }) => lookup(path)?.isCredential);
		expect(result!.settings.length).toBeGreaterThan(50);
		expect(secrets).toEqual([]);
		const answer = await ask("set-setting", { path: "searxng.token", value: "stolen" });
		expect(answer.error).toContain("host terminal");
	});

	it("stores a valid choice, clears it again, and rejects a value the panel does not offer", async () => {
		const { result } = await ask("settings", {});
		const number = result!.settings.find(({ path, kind }) => kind === "choice" && lookup(path)?.type === "number")!;
		const choice = number.options!.find(({ value }) => value !== number.value)!;
		const stored = await ask("set-setting", { path: number.path, value: choice.value });
		expect(stored.result?.settings.find(({ path }) => path === number.path)?.value).toBe(choice.value);
		expect(lookup(number.path)!.layered(settings)).toBe(Number(choice.value));
		expect((await ask("set-setting", { path: number.path, value: "12345678" })).error).toContain("not a valid value");
		const cleared = await ask("set-setting", { path: number.path, value: null });
		expect(cleared.result?.settings.find(({ path }) => path === number.path)?.value).toBe(number.value);
	});

	it("streams a side answer with its earlier turns, and stops it when the guest gives up", async () => {
		guest.send({
			t: "query",
			reqId: 7,
			query: { kind: "btw", thread: "t", question: "why", history: [{ question: "q", answer: "a" }] },
		});
		expect(await guest.expect("query-delta")).toEqual({ t: "query-delta", reqId: 7, text: "par" });
		expect((await guest.expect("query-result")).result).toEqual({ answer: "partial no more" });
		expect(sideTurn?.history).toHaveLength(2);

		guest.send({ t: "query", reqId: 8, query: { kind: "btw", thread: "t", question: "forever", history: [] } });
		await guest.expect("query-delta");
		guest.send({ t: "query-cancel", reqId: 8 });
		expect((await guest.expect("query-result")).error).toBe("aborted");
	});
});

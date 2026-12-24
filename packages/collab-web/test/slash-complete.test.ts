/** Which rows the slash palette offers, and whether Enter runs the draft or takes a row. */
import { describe, expect, it } from "bun:test";
import type { CollabCommandInfo } from "@oh-my-pi/pi-wire";
import { completeSlash } from "../src/lib/slash-complete";
import { guestClient } from "./helpers/Ucollabweb1";

const COMMANDS: CollabCommandInfo[] = [
	{ name: "model", aliases: ["models"], description: "Switch model", hint: "[model]", source: "builtin" },
	{ name: "compact", description: "Summarize the context", source: "builtin" },
	{
		name: "goal",
		source: "builtin",
		subcommands: [{ name: "set", usage: "<objective>" }, { name: "show" }],
	},
	{ name: "remodel", source: "file" },
];
const labels = (text: string) => completeSlash(text, COMMANDS).items.map(item => item.label);

describe("slash completion", () => {
	it("lists everything for a bare slash and ranks prefixes before substrings", () => {
		expect(labels("/")).toHaveLength(COMMANDS.length);
		expect(labels("/mod")).toEqual(["/model", "/remodel"]);
		expect(labels("/models")).toEqual(["/model"]);
		expect(labels("/summar")).toEqual(["/compact"]);
	});

	it("lets Enter run a complete name but take the row for a partial one", () => {
		expect(completeSlash("/compact", COMMANDS).exact).toBe(true);
		expect(completeSlash("/comp", COMMANDS).exact).toBe(false);
	});

	it("offers subcommands without swallowing the bare command", () => {
		expect(completeSlash("/goal ", COMMANDS)).toMatchObject({ exact: true, items: [{ insert: "/goal set " }, {}] });
		expect(completeSlash("/goal sh", COMMANDS)).toMatchObject({ exact: false, items: [{ insert: "/goal show" }] });
	});

	it("stays closed for paths, free arguments and multi-line text", () => {
		for (const text of ["/etc/hosts", "/model opus high", "/goal set a b", "/compact\nmore"]) {
			expect(labels(text)).toEqual([]);
		}
	});
});

describe("command runs", () => {
	it("collects output for its own command and fails a running one when the session ends", () => {
		const client = guestClient();
		client.sendCommand("/compact");
		client.sendCommand("/usage");
		const [first, second] = client.getSnapshot().commandRuns;
		client.applyFrameForTest({ t: "command-output", reqId: first!.reqId, text: "one" });
		client.applyFrameForTest({ t: "command-output", reqId: first!.reqId, text: "two" });
		client.applyFrameForTest({ t: "command-end", reqId: first!.reqId });
		expect(client.getSnapshot().commandRuns).toMatchObject([
			{ output: "one\n\ntwo", status: "done" },
			{ output: "", status: "running" },
		]);
		client.applyFrameForTest({ t: "bye", reason: "done" });
		expect(client.getSnapshot().commandRuns.find(run => run.reqId === second!.reqId)?.status).toBe("failed");
		expect(client.getSnapshot().commands).toBeNull();
	});
});

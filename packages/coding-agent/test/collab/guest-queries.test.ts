/** What a guest may read from the host by asking: only what the session already shows. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import * as path from "node:path";
import { TempDir } from "@oh-my-pi/pi-utils";
import {
	hostContext,
	joinRawGuest,
	type RawGuest,
	runDeferred,
	sessionHeader,
	startHost,
} from "../helpers/tcodingagen21";
import { installInMemoryRelay, uninstallInMemoryRelay } from "./helpers/in-memory-relay";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
	"base64",
);
let dir: TempDir;
let guest: RawGuest;

beforeAll(() => {
	installInMemoryRelay();
});
beforeEach(async () => {
	dir = TempDir.createSync("@collab-query-");
	await Bun.write(path.join(dir.path(), "shown.png"), PNG);
	await Bun.write(path.join(dir.path(), "private.png"), PNG);
	await Bun.write(path.join(dir.path(), "notes.txt"), "secret");
	const text = '<img src="shown.png" alt="A">\n\n![notes](notes.txt)\n\nprivate.png is not embedded';
	const entries = [
		{ type: "message", id: "a", parentId: null, message: { role: "assistant", content: [{ type: "text", text }] } },
	];
	const ctx = hostContext(
		{ sessionManager: { getEntries: () => entries } },
		{ header: sessionHeader("q", dir.path()), entries: [] },
	);
	const host = await startHost(ctx);
	guest = await joinRawGuest(host.viewLink);
	expect((await guest.expect("welcome")).queries).toBe(true);
});
afterEach(async () => {
	await runDeferred();
	dir.removeSync();
});
afterAll(uninstallInMemoryRelay);

describe("collab guest image queries", () => {
	it("sends an image a reply embeds, to a read-only guest too", async () => {
		guest.send({ t: "query", reqId: 5, query: { kind: "image", src: "shown.png" } });
		expect(await guest.expect("query-result")).toEqual({
			t: "query-result",
			reqId: 5,
			result: { data: PNG.toString("base64"), mimeType: "image/png" },
		});
	});

	it.each([
		["a file a reply only mentions", "private.png", "not an image of this session"],
		["another spelling of an embedded path", "./shown.png", "not an image of this session"],
		["an embedded file that is no image", "notes.txt", "is not an image"],
		["a web address", "https://example.com/a.png", "not an image of this session"],
	])("refuses %s", async (_name, src, error) => {
		guest.send({ t: "query", reqId: 1, query: { kind: "image", src } });
		const answer = await guest.expect("query-result");
		expect(answer.result).toBeUndefined();
		expect(answer.error).toContain(error);
	});
});

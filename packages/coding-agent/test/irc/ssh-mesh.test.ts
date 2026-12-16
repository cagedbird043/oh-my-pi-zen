import { afterEach, beforeEach, expect, it, vi } from "bun:test";
import { Settings } from "../../src/config/settings";
import * as daemon from "../../src/daemon/client";
import type { DaemonClient } from "../../src/daemon/protocol";
import { AgentProtocolHandler } from "../../src/internal-urls/agent-protocol";
import { parseInternalUrl } from "../../src/internal-urls/parse";
import { IrcBus } from "../../src/irc/bus";
import type { IrcMessage } from "../../src/irc/irc-types";
import { bindAgentMesh } from "../../src/irc/mesh";
import type { MeshDown, MeshUp } from "../../src/irc/mesh-protocol";
import * as ssh from "../../src/irc/ssh-mesh";
import { AgentRegistry } from "../../src/registry/agent-registry";
import type { AgentSession } from "../../src/session/agent-session";
import type { ToolSession } from "../../src/tools";
import { WaitTool } from "../../src/tools/wait";

// The same PID as the caller on every remote machine. The SSH helper also has a
// separate PID in that namespace, which must never show up in its own roster.
const pid = process.pid;
const proxy = pid + 1;
const handler = new AgentProtocolHandler();
let stop: () => void;
let session: ToolSession;
let inbox: IrcMessage[];
interface Channel {
	host: string;
	frames: MeshUp[];
	sent: Promise<Extract<MeshUp, { t: "send" }>>;
	received: Promise<void>;
	receive(message: MeshDown): void;
	close(): void;
}
let channels: Channel[];

beforeEach(async () => {
	AgentRegistry.resetGlobalForTests();
	IrcBus.resetGlobalForTests();
	const settings = Settings.isolated({ "task.crossInstance": true, "launch.enabled": false });
	const registry = AgentRegistry.global();
	inbox = [];
	channels = [];
	const main = {
		sessionManager: { onSessionNameChanged: () => () => {}, onLocationChanged: () => () => {} },
		registerSessionChangeCallback: () => () => {},
		hasIrcInterrupts: () => false,
		deliverIrcMessage: async (message: IrcMessage) => {
			inbox.push(message);
			return "injected";
		},
	} as unknown as AgentSession;
	registry.register({ id: "Main", kind: "main", displayName: "Main", session: main });
	session = { settings, agentRegistry: registry, getAgentId: () => "Main", cwd: process.cwd() } as ToolSession;
	const local = Promise.withResolvers<void>();
	vi.spyOn(daemon, "daemonClient").mockImplementation(async () => {
		local.resolve();
		return { welcome: { caps: {} } } as DaemonClient;
	});
	vi.spyOn(ssh, "openSshMesh").mockImplementation((host, down, disconnect) => {
		const sent = Promise.withResolvers<Extract<MeshUp, { t: "send" }>>();
		const received = Promise.withResolvers<void>();
		const channel: Channel = {
			sent: sent.promise,
			received: received.promise,
			host,
			frames: [],
			receive: message => down(message, proxy),
			close: () => disconnect(new Error("lost SSH"), true),
		};
		channels.push(channel);
		const ready = Promise.resolve().then(() =>
			channel.receive({
				t: "roster",
				peers: [pid, proxy].map(id => ({
					pid: id,
					status: "idle",
					title: host,
					project: "/remote",
					sessionFile: null,
					agents: [],
				})),
			}),
		);
		return {
			ready,
			close: channel.close,
			send: line => {
				const frame: MeshUp = JSON.parse(line);
				channel.frames.push(frame);
				if (frame.t === "send") sent.resolve(frame);
				if (frame.t === "receipt") received.resolve();
			},
		};
	});
	stop = bindAgentMesh(process.cwd(), settings, main);
	await local.promise;
});

afterEach(() => {
	stop();
	vi.restoreAllMocks();
	vi.useRealTimers();
	IrcBus.resetGlobalForTests();
	AgentRegistry.resetGlobalForTests();
});

function read(address: string) {
	return handler.resolve(parseInternalUrl(`agent://${address}`), { session });
}
function write(address: string, body: string) {
	return handler.write(parseInternalUrl(`agent://${address}`), body, { session });
}

it("shares a connection across concurrent discovery and never confuses a remote PID with this process or another host", async () => {
	const [text, json] = await Promise.all([read("Mac/peers?all"), read("Mac/peers?json"), read("win/peers")]);
	expect(text.content).toContain(`agent://Mac/${pid}`);
	expect(JSON.parse(json.content)).toMatchObject([{ host: "Mac", pid }]);
	expect(channels.map(channel => channel.host)).toEqual(["Mac", "win"]);
	const [mac, win] = channels;
	const pending = write(`Mac/${pid}/Build.Child?progress`, "first\nsecond");
	const frame = await mac.sent;
	expect(frame).toMatchObject({ toPid: pid, from: "Main", to: "Build.Child", body: "first\nsecond", progress: true });
	win.receive({ t: "receipt", id: frame.id, receipt: { to: "Build.Child", outcome: "failed" } });
	mac.receive({ t: "receipt", id: frame.id, receipt: { to: "Build.Child", outcome: "injected" } });
	expect((await pending).details?.message?.receipts).toEqual([{ to: `Mac/${pid}/Build.Child`, outcome: "injected" }]);
	expect(IrcBus.global().unansweredSends("Main", 0)).toEqual([]);
});

it("wait ignores progress, then accepts the remote reply under its original SSH address", async () => {
	const pending = write(`box/${pid}`, "question");
	const [channel] = channels;
	const frame = await channel.sent;
	channel.receive({ t: "receipt", id: frame.id, receipt: { to: "Main", outcome: "woken" } });
	await pending;
	const waiting = new WaitTool(session).execute("wait", {});
	const reply = { t: "deliver", fromPid: pid, from: "Main", to: "Main" } as const;
	channel.receive({ ...reply, id: "update", body: "working", progress: true });
	await channel.received;
	expect(IrcBus.global().unansweredSends("Main", 0)).toMatchObject([{ to: `box/${pid}`, promised: true }]);
	channel.receive({ ...reply, id: "done", body: "answer" });
	expect((await waiting).details?.interrupted).toBe(true);
	expect(inbox.map(message => [message.from, message.body])).toEqual([
		[`box/${pid}`, "working"],
		[`box/${pid}`, "answer"],
	]);
	expect(IrcBus.global().unansweredSends("Main", 0)).toEqual([]);
});

it("cancels a send while connecting without publishing it or dropping another caller's discovery", async () => {
	const abort = new AbortController();
	const sending = handler.write(parseInternalUrl(`agent://box/${pid}`), "cancelled", {
		session,
		signal: abort.signal,
	});
	const discovering = read("box/peers");
	abort.abort();
	await expect(sending).rejects.toThrow();
	expect((await discovering).content).toContain(`agent://box/${pid}`);
	expect(channels.map(channel => channel.frames)).toEqual([[]]);
});

it("ends a reply wait on lost contact without claiming the recipient finished", async () => {
	vi.useFakeTimers();
	const pending = write(`box/${pid}`, "question");
	const [channel] = channels;
	const frame = await channel.sent;
	channel.receive({ t: "receipt", id: frame.id, receipt: { to: "Main", outcome: "injected" } });
	await pending;
	const waiting = new WaitTool(session).execute("wait", {});
	channel.close();
	expect((await waiting).content).toMatchObject([
		{ text: expect.stringContaining(`Lost contact with \`box/${pid}\``) },
	]);
});

it("reports unconfirmed delivery on disconnect and reconnects without replaying the request", async () => {
	vi.useFakeTimers();
	const pending = write(`box/${pid}`, "run once");
	const [channel] = channels;
	await channel.sent;
	expect(channel.frames).toMatchObject([{ t: "send", body: "run once" }]);
	channel.close();
	expect((await pending).details?.message?.receipts).toMatchObject([
		{ outcome: "failed", error: expect.stringContaining("unconfirmed") },
	]);
	vi.advanceTimersByTime(1000);
	expect(channels.map(channel => channel.host)).toEqual(["box", "box"]);
	await read("box/peers");
	expect(channels[1].frames).toEqual([]);
});

it("cannot open SSH through local JSON paths, option-like hosts, invalid destinations, or disabled messaging", async () => {
	for (const path of ["-oProxyCommand/peers", "box/0", "box/7/extra/path", "box/7/%2Fother"]) {
		await expect(write(path, "question")).rejects.toThrow();
	}
	await expect(read("Box/0")).rejects.toThrow();
	await expect(read("-oProxyCommand/peers")).rejects.toThrow();
	session = { ...session, taskDepth: 1, settings: Settings.isolated({ "task.peerMessaging": false }) };
	await expect(read("box/peers?all")).rejects.toThrow();
	await expect(write("box/7", "question")).rejects.toThrow();
	session = { ...session, taskDepth: 0, settings: Settings.isolated({ "task.crossInstance": false }) };
	await expect(read("box/peers")).rejects.toThrow();
	await expect(write("box/7", "question")).rejects.toThrow();
	expect(channels).toEqual([]);
});

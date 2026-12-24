/**
 * End-to-end contract of guest slash commands: a writable guest that advertises them gets the host's list and
 * private replies; read-only and older guests get neither, and host-only commands are refused.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { CollabHost } from "@oh-my-pi/pi-coding-agent/collab/host";
import { reportHostFeedback } from "@oh-my-pi/pi-coding-agent/collab/command-feedback";
import { hostContext, joinRawGuest, type RawGuest, runDeferred, startHost } from "../helpers/tcodingagen21";
import { installInMemoryRelay, uninstallInMemoryRelay } from "./helpers/in-memory-relay";

let host: CollabHost;
let prompts: { content: unknown; from?: string }[];
let templates: string[];
let metadataListeners: Set<() => void>;
let modes: { planModeEnabled: boolean; vibeModeEnabled: boolean; loopModeEnabled: boolean };
let goal: { goal: { status: string; objective: string } } | undefined;
let loopPrompt: string | undefined;
let sessionListeners: Set<(event: { type: string }) => void>;

beforeAll(() => {
	installInMemoryRelay();
});

beforeEach(async () => {
	prompts = [];
	templates = [];
	metadataListeners = new Set();
	goal = undefined;
	loopPrompt = undefined;
	sessionListeners = new Set();
	const ctx = hostContext({
		planModeEnabled: false,
		vibeModeEnabled: false,
		preciseModeEnabled: false,
		goalModeEnabled: false,
		goalModePaused: false,
		loopModeEnabled: false,
		handleGoalModeCommand: async (objective?: string) => {
			if (objective) goal = { goal: { status: "active", objective } };
			return true;
		},
		handleGuidedGoalCommand: () => {
			for (const listener of sessionListeners) listener({ type: "agent_start" });
			return Promise.withResolvers<boolean>().promise;
		},
		handleLoopCommand: async (args: string) => {
			if (args === "0") {
				reportHostFeedback("error", "Loop count must be positive.");
				return undefined;
			}
			modes.loopModeEnabled = true;
			return args || undefined;
		},
		setLoopPrompt: (prompt: string) => {
			loopPrompt = prompt;
		},
		disableLoopMode: () => {
			modes.loopModeEnabled = false;
		},
		skillCommands: new Map(),
		handlePlanModeCommand: async () => {
			if (modes.vibeModeEnabled) {
				reportHostFeedback("warning", "Exit vibe mode first.");
				return false;
			}
			modes.planModeEnabled = !modes.planModeEnabled;
			return false;
		},
		session: {
			customCommands: [],
			mcpPromptCommands: [],
			skills: [],
			promptTemplates: [],
			slashCommands: [{ name: "deploy", description: "Ship it", argumentHint: "<env>" }],
			setSlashCommands: () => {},
			isSpotlightCompactionAvailable: () => false,
			getPlanModeState: () => (modes.planModeEnabled ? { enabled: true } : undefined),
			getGoalModeState: () => goal,
			subscribe: (listener: (event: { type: string }) => void) => {
				sessionListeners.add(listener);
				return () => sessionListeners.delete(listener);
			},
			subscribeCommandMetadataChanged: (listener: () => void) => {
				metadataListeners.add(listener);
				return () => metadataListeners.delete(listener);
			},
			promptCustomMessage: async (message: { content: unknown; details?: { from?: string } }) => {
				prompts.push({ content: message.content, from: message.details?.from });
			},
			prompt: async (text: string) => {
				templates.push(text);
				return true;
			},
		},
	});
	const session = ctx.session as unknown as Record<string, unknown>;
	session.settings = ctx.settings;
	session.sessionManager = ctx.sessionManager;
	modes = ctx as unknown as typeof modes;
	host = await startHost(ctx);
});

afterEach(runDeferred);
afterAll(uninstallInMemoryRelay);

async function join(link: string, commands: boolean): Promise<RawGuest> {
	const guest = await joinRawGuest(link, { name: "web", capabilities: commands ? { commands: true } : undefined });
	await guest.expect("welcome");
	return guest;
}

describe("collab guest commands", () => {
	it("lists commands for a writer that asks, hides host-only ones, and refreshes the list", async () => {
		const guest = await join(host.link, true);
		const { commands } = await guest.expect("commands");
		const names = commands.map(command => command.name);
		expect(names).toEqual(expect.arrayContaining(["compact", "model", "plan", "goal", "loop", "vibe", "deploy"]));
		for (const hidden of ["login", "secrets", "exit", "quit", "restart", "stats"])
			expect(names).not.toContain(hidden);
		expect(commands.find(command => command.name === "deploy")).toMatchObject({ source: "file", hint: "<env>" });

		for (const listener of metadataListeners) listener();
		await guest.expect("commands");
	});

	it("keeps guests without the capability on the old grammar", async () => {
		const guest = await join(host.link, false);
		guest.barrier();
		await guest.expect("error");
	});

	it("neither lists nor runs commands for a view link", async () => {
		const guest = await join(host.viewLink, true);
		guest.send({ t: "command", reqId: 1, text: "/plan" });
		expect((await guest.expect("error")).message).toContain("read-only");
		expect(modes.planModeEnabled).toBe(false);
	});

	it("replies only to the guest that ran the command", async () => {
		const [runner, other] = [await join(host.link, true), await join(host.link, true)];
		await runner.expect("commands");
		await other.expect("commands");
		runner.send({ t: "command", reqId: 7, text: "/plan on" });
		expect(await runner.next()).toEqual({ t: "command-output", reqId: 7, text: "Plan mode on." });
		expect(await runner.next()).toEqual({ t: "command-end", reqId: 7 });
		expect(modes.planModeEnabled).toBe(true);
		other.barrier();
		await other.expect("error");
	});

	it("submits the prompt a command produces with the guest's badge", async () => {
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text: "/plan add retries" });
		await guest.expect("command-end");
		expect(prompts).toEqual([{ content: "add retries", from: "web" }]);
	});

	it.each(["/login", "/exit", "/secrets", "/stats", "/quit"])("refuses %s", async text => {
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text });
		expect((await guest.expect("command-end")).error).toContain("only available in the host terminal");
		expect(prompts).toEqual([]);
	});

	it("reports a mode conflict to the guest", async () => {
		modes.vibeModeEnabled = true;
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text: "/plan on" });
		expect((await guest.expect("command-end")).error).toContain("Exit vibe mode first");
		expect(modes.planModeEnabled).toBe(false);
	});

	it("routes file commands to the session and unknown slash text to the model", async () => {
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text: "/deploy prod" });
		await guest.expect("command-end");
		guest.send({ t: "command", reqId: 2, text: "/etc/hosts looks wrong" });
		await guest.expect("command-end");
		expect(templates).toEqual(["/deploy prod"]);
		expect(prompts.map(prompt => prompt.content)).toEqual(["/etc/hosts looks wrong"]);
	});

	it("sets a goal through the host and reports it", async () => {
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text: "/goal ship it" });
		expect((await guest.expect("command-output")).text).toBe("Goal (active): ship it");
		expect((await guest.expect("command-end")).error).toBeUndefined();
	});

	it("starts a loop with the guest's prompt and turns it off", async () => {
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text: "/loop fix the bug" });
		await guest.expect("command-end");
		expect(loopPrompt).toBe("fix the bug");
		expect(prompts).toEqual([{ content: "fix the bug", from: "web" }]);
		guest.send({ t: "command", reqId: 2, text: "/loop off" });
		expect((await guest.expect("command-output")).text).toBe("Loop mode off.");
		expect(modes.loopModeEnabled).toBe(false);
	});

	it("returns what the host refuses instead of claiming the mode changed", async () => {
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text: "/loop 0" });
		expect(await guest.next()).toEqual({
			t: "command-end",
			reqId: 1,
			error: "Loop count must be positive.",
		});
		expect(prompts).toEqual([]);
	});

	it("ends /guided-goal once its interview turn starts, not when the turn is over", async () => {
		const guest = await join(host.link, true);
		await guest.expect("commands");
		guest.send({ t: "command", reqId: 1, text: "/guided-goal faster builds" });
		expect((await guest.expect("command-output")).text).toBe("Goal interview started.");
		expect((await guest.expect("command-end")).error).toBeUndefined();
	});
});

/**
 * Slash commands a writable collab guest runs on the host.
 *
 * Text-mode builtins run through the same handlers ACP and RPC use. Modes the interactive host owns (plan, goal,
 * loop, vibe, precise), session switches and directory moves go through the host's own controllers instead, so the terminal and the
 * guest never disagree about them. Everything else that is not a builtin (skills, extension, custom and file
 * commands) takes the session's normal prompt path.
 */
import type { ImageContent } from "@oh-my-pi/pi-ai";
import { logger } from "@oh-my-pi/pi-utils";
import type { CollabCommandHostFrame, CollabCommandInfo } from "@oh-my-pi/pi-wire";
import { buildSkillCommandPrompt, isKnownSkillCommand } from "../modes/skill-command";
import type { InteractiveModeContext } from "../modes/types";
import { executeAcpBuiltinSlashCommand } from "../slash-commands/acp-builtins";
import { buildAvailableSlashCommands } from "../slash-commands/available-commands";
import { reloadTuiPluginState } from "../slash-commands/builtin-marketplace";
import { resolveResumeTarget } from "../session/session-listing";
import { lookupBuiltinSlashCommand } from "../slash-commands/builtin-registry";
import { parseSlashCommand } from "../slash-commands/helpers/parse";
import { withHostFeedback } from "./command-feedback";

/** Builtins with a text handler that still only make sense at the host machine. */
const HOST_ONLY_COMMANDS: Record<string, true> = { stats: true };
/** Concurrent commands per host; one may wait on a dialog while others run. */
const MAX_RUNNING_COMMANDS = 16;
const MAX_DESCRIPTION_LENGTH = 300;
const HOST_FEATURES = { plan: true, loop: true, goal: true } as const;

/** What a command needs from the room; bound to the guest that sent it. */
export interface GuestCommandPort {
	send(frame: CollabCommandHostFrame): void;
	/** Submit a prompt as this guest, badge included. */
	prompt(text: string, images: ImageContent[] | undefined, followUp: boolean): void;
	/** Report a failure that surfaces after the command itself ended. */
	fail(message: string): void;
}

export interface GuestCommand {
	reqId: number;
	text: string;
	images?: ImageContent[];
	followUp: boolean;
}

interface HostRouteResult {
	/** Shown when the host itself said nothing. */
	message?: string;
	prompt?: string;
}
type HostRoute = (
	ctx: InteractiveModeContext,
	args: string,
	images: ImageContent[] | undefined,
) => Promise<HostRouteResult>;

function toggled(label: string, on: boolean): HostRouteResult {
	return { message: `${label} mode ${on ? "on" : "off"}.` };
}

/** Waits for `action`, or only until it starts a turn: the turn outlives the command. */
async function untilTurnStarts(ctx: InteractiveModeContext, action: () => Promise<unknown>): Promise<void> {
	const { promise: started, resolve } = Promise.withResolvers<void>();
	const unsubscribe = ctx.session.subscribe(event => {
		if (event.type === "agent_start") resolve();
	});
	try {
		await Promise.race([action(), started]);
	} finally {
		unsubscribe();
	}
}

/** Builtins whose state lives in the interactive host. */
const HOST_ROUTES: Readonly<Record<string, HostRoute>> = {
	goal: async (ctx, args, images) => {
		await ctx.handleGoalModeCommand(args || undefined, images && { images });
		const goal = ctx.session.getGoalModeState()?.goal;
		return { message: goal ? `Goal (${goal.status}): ${goal.objective}` : "No active goal." };
	},
	"guided-goal": async (ctx, args, images) => {
		await untilTurnStarts(ctx, () => ctx.handleGuidedGoalCommand(args || undefined, images && { images }));
		return { message: "Goal interview started." };
	},
	loop: async (ctx, args) => {
		if (args.trim().toLowerCase() === "off") {
			if (ctx.loopModeEnabled) ctx.disableLoopMode();
			return toggled("Loop", false);
		}
		const prompt = await ctx.handleLoopCommand(args);
		// The first iteration is submitted by the guest's prompt; the host repeats it from there.
		if (prompt) ctx.setLoopPrompt(prompt);
		return prompt ? { prompt } : toggled("Loop", ctx.loopModeEnabled);
	},
	vibe: async (ctx, args, images) => {
		await untilTurnStarts(ctx, () => ctx.handleVibeModeCommand(args || undefined, images && { images }));
		return toggled("Vibe", ctx.vibeModeEnabled);
	},
	precise: async (ctx, args, images) => {
		await untilTurnStarts(ctx, () => ctx.handlePreciseModeCommand(args || undefined, images && { images }));
		return toggled("Precise", ctx.preciseModeEnabled);
	},
	move: async (ctx, args) => {
		// Without a path the host opens a picker only its terminal can show.
		if (!args) throw new Error("Usage: /move <path>");
		await ctx.handleMoveCommand(args);
		return { message: `Working directory: ${ctx.sessionManager.getCwd()}` };
	},
	new: async ctx => {
		await ctx.handleNewCommand();
		return { message: "New session started." };
	},
	clear: async ctx => {
		await ctx.handleResetContextCommand();
		return { message: "Context cleared; the session continues." };
	},
	resume: async (ctx, args) => {
		if (!args) throw new Error("Usage: /resume <session id>");
		const { sessionManager } = ctx;
		const target = await resolveResumeTarget(args, sessionManager.getCwd(), sessionManager.getSessionDir(), {
			allowGlobalFallback: true,
		});
		if (!target) throw new Error(`Session "${args}" not found.`);
		await ctx.handleResumeSession(target.session.path, { continuation: target.continuation });
		return { message: "Session resumed." };
	},
	wt: async (ctx, args) => {
		await ctx.handleWorktreeCommand(args || undefined);
		return { message: `Working directory: ${ctx.sessionManager.getCwd()}` };
	},
};

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export class GuestCommandRunner {
	readonly #ctx: InteractiveModeContext;
	#running = 0;

	constructor(ctx: InteractiveModeContext) {
		this.#ctx = ctx;
	}

	/** Commands a guest may run now, in palette order. */
	async list(): Promise<CollabCommandInfo[]> {
		const { session } = this.#ctx;
		// The session already holds the discovered file commands; listing must not rescan the disk.
		const available = await buildAvailableSlashCommands(session, HOST_FEATURES, async () => [
			...session.slashCommands,
		]);
		const commands: CollabCommandInfo[] = [];
		const names = new Set<string>();
		for (const { name, aliases, description, input, subcommands, source } of available) {
			if (source === "builtin" && HOST_ONLY_COMMANDS[name]) continue;
			names.add(name);
			commands.push({
				name,
				aliases,
				description: description?.slice(0, MAX_DESCRIPTION_LENGTH),
				hint: input?.hint,
				subcommands,
				source,
			});
		}
		// Host-routed modes without a text handler are not in the shared list.
		for (const name in HOST_ROUTES) {
			if (names.has(name)) continue;
			const command = lookupBuiltinSlashCommand(name);
			if (!command) continue;
			commands.push({
				name,
				aliases: command.aliases,
				description: command.description.slice(0, MAX_DESCRIPTION_LENGTH),
				hint: command.inlineHint,
				source: "builtin",
			});
		}
		return commands;
	}

	/** Runs one command; always ends it with exactly one `command-end`. */
	async run(command: GuestCommand, port: GuestCommandPort): Promise<void> {
		const { reqId } = command;
		if (this.#running >= MAX_RUNNING_COMMANDS) {
			port.send({ t: "command-end", reqId, error: "Too many commands are still running on the host." });
			return;
		}
		this.#running++;
		try {
			const error = await this.#dispatch(command, port);
			port.send({ t: "command-end", reqId, error });
		} catch (error) {
			logger.warn("collab guest command failed", { error: errorText(error) });
			port.send({ t: "command-end", reqId, error: errorText(error) });
		} finally {
			this.#running--;
		}
	}

	/** @returns why the command was refused, if it was. */
	async #dispatch(command: GuestCommand, port: GuestCommandPort): Promise<string | undefined> {
		const { reqId, text, images, followUp } = command;
		const ctx = this.#ctx;
		const parsed = parseSlashCommand(text);
		const builtin = parsed && lookupBuiltinSlashCommand(parsed.name);
		if (!parsed || !builtin) {
			this.#submit(text, images, followUp, port);
			return undefined;
		}
		const { name } = builtin;
		const route = HOST_ROUTES[name];
		if (HOST_ONLY_COMMANDS[name] || (!route && !builtin.handle)) {
			return `/${name} is only available in the host terminal.`;
		}
		const output = (body: string): void => port.send({ t: "command-output", reqId, text: body });
		if (route) return this.#runRoute(route, parsed.args, command, port);
		const { session } = ctx;
		const { sessionManager } = session;
		let warning: string | undefined;
		const result = await executeAcpBuiltinSlashCommand(text, {
			session,
			sessionManager,
			settings: session.settings,
			cwd: sessionManager.getCwd(),
			output,
			warn: body => {
				warning = warning ? `${warning}\n${body}` : body;
			},
			refreshCommands: () => ctx.refreshSlashCommandState(),
			reloadPlugins: () => reloadTuiPluginState(ctx),
			notifySessionPinChanged: (sessionId, pinned) => ctx.applySessionPin(sessionId, pinned),
			mcpManager: ctx.mcpManager,
			setPlanMode: async enabled => {
				if (ctx.planModeEnabled === enabled) return;
				let reason = "Plan mode was not changed.";
				await withHostFeedback(
					(level, message) => {
						if (level !== "info") reason = message;
					},
					() => ctx.handlePlanModeCommand(),
				);
				if (ctx.planModeEnabled !== enabled) throw new Error(reason);
			},
		});
		if (result !== false && "prompt" in result) {
			port.prompt(result.prompt, images, followUp);
		} else if (warning !== undefined && result !== false && !result.failed) {
			port.send({ t: "command-output", reqId, text: warning, level: "warning" });
			return undefined;
		}
		return warning;
	}

	/** Runs a host-owned mode; what the host says about it is the command's output. */
	async #runRoute(
		route: HostRoute,
		args: string,
		{ reqId, images, followUp }: GuestCommand,
		port: GuestCommandPort,
	): Promise<string | undefined> {
		let ended = false;
		let answered = false;
		let failure: string | undefined;
		const result = await withHostFeedback(
			(level, message) => {
				// Work the command left running still speaks in its name; only its failures concern the guest.
				if (ended) {
					if (level === "error") port.fail(message);
					return;
				}
				answered = true;
				if (level === "error") failure = failure ? `${failure}\n${message}` : message;
				else
					port.send({
						t: "command-output",
						reqId,
						text: message,
						...(level === "warning" ? { level } : {}),
					});
			},
			() => route(this.#ctx, args, images),
		);
		ended = true;
		if (failure !== undefined) return failure;
		if (result.message && !answered) port.send({ t: "command-output", reqId, text: result.message });
		if (result.prompt) port.prompt(result.prompt, images, followUp);
		return undefined;
	}

	/** Skills, extension, custom and file commands: the turn they start outlives the command. */
	#submit(text: string, images: ImageContent[] | undefined, followUp: boolean, port: GuestCommandPort): void {
		const ctx = this.#ctx;
		const streamingBehavior = followUp ? "followUp" : "steer";
		const name = parseSlashCommand(text)?.name;
		const failed = (error: unknown): void => port.fail(errorText(error));
		if (isKnownSkillCommand(ctx, text)) {
			buildSkillCommandPrompt(ctx, text, streamingBehavior, images)
				.then(built => built && ctx.session.promptCustomMessage(built.message, built.options))
				.catch(failed);
			return;
		}
		const token = text.slice(1).split(/\s/, 1)[0];
		const { session } = ctx;
		const known =
			name !== undefined &&
			(session.extensionRunner?.getCommand(token ?? name) !== undefined ||
				session.customCommands.some(entry => entry.command.name === token) ||
				session.mcpPromptCommands.some(entry => entry.command.name === token) ||
				session.slashCommands.some(entry => entry.name === token) ||
				session.promptTemplates.some(entry => entry.name === token));
		// Slash text that names nothing is prose, as in the terminal: it goes to the model with the guest's badge.
		if (!known) {
			port.prompt(text, images, followUp);
			return;
		}
		session.prompt(text, { images, streamingBehavior }).catch(failed);
	}
}

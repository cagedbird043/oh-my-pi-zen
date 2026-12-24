/** Panels the web client opens itself for commands whose terminal version is a picker. */
import type { CollabCommandInfo } from "@oh-my-pi/pi-wire";

export type PanelKind = "model" | "sessions" | "tree" | "btw" | "settings";

export interface OpenPanel {
	kind: PanelKind;
	/** The question `/btw` came with. */
	question?: string;
}

interface PanelCommand {
	kind: PanelKind;
	description: string;
	hint?: string;
	/** With an argument the host runs the command itself. */
	bareOnly?: true;
}

const PANEL_COMMANDS: Readonly<Record<string, PanelCommand>> = {
	model: { kind: "model", description: "Choose the model and reasoning effort", bareOnly: true },
	switch: { kind: "model", description: "Switch model for this session", bareOnly: true },
	effort: { kind: "model", description: "Set reasoning effort", bareOnly: true },
	resume: { kind: "sessions", description: "Open another session", hint: "[session id]", bareOnly: true },
	tree: { kind: "tree", description: "Go back to an earlier point, or to another branch" },
	branch: { kind: "tree", description: "Continue from an earlier message" },
	rewind: { kind: "tree", description: "Continue from an earlier message" },
	btw: { kind: "btw", description: "Ask a side question the conversation never sees", hint: "[question]" },
	settings: { kind: "settings", description: "Change settings on the host" },
};

/** The panel `text` opens, if this client answers that command itself. */
export function panelFor(text: string): OpenPanel | undefined {
	const match = /^\/([\w-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
	if (!match) return undefined;
	const [, name, args] = match;
	const command = Object.hasOwn(PANEL_COMMANDS, name!) ? PANEL_COMMANDS[name!] : undefined;
	if (!command || (args && command.bareOnly)) return undefined;
	return { kind: command.kind, question: command.kind === "btw" ? args : undefined };
}

/** The host's commands plus those only a panel answers. */
export function withPanelCommands(commands: readonly CollabCommandInfo[]): readonly CollabCommandInfo[] {
	const names = new Set(commands.map(command => command.name));
	const added: CollabCommandInfo[] = [];
	for (const [name, { description, hint }] of Object.entries(PANEL_COMMANDS)) {
		if (!names.has(name)) added.push({ name, description, hint, source: "builtin" });
	}
	return [...commands, ...added];
}

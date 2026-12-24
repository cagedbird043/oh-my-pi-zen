/**
 * Slash commands run by collab guests on the host: an optional v3 extension.
 *
 * A guest advertises `capabilities.commands` in `hello`. A host that supports it answers a writable guest
 * with a `commands` frame, which is also how the guest learns the host understands `command` frames; without
 * one the guest keeps treating slash text as unavailable. Output is targeted at the guest that asked and never
 * enters the transcript.
 */
import type { ImageContent } from "./index";

export type CollabCommandSource = "builtin" | "skill" | "extension" | "custom" | "mcp_prompt" | "file";

export interface CollabCommandInfo {
	name: string;
	aliases?: string[];
	description?: string;
	/** Usage hint for the text after the command name. */
	hint?: string;
	subcommands?: { name: string; description?: string; usage?: string }[];
	source: CollabCommandSource;
}

export type CollabCommandGuestFrame = {
	t: "command";
	/** Guest-chosen id echoed by every reply to this command. */
	reqId: number;
	/** The whole invocation, leading slash included. */
	text: string;
	images?: ImageContent[];
	/** A prompt the command produces waits for the running turn instead of steering it. */
	followUp?: true;
};

export type CollabCommandHostFrame =
	/** The full list; sent after the welcome and again whenever it changes. */
	| { t: "commands"; commands: CollabCommandInfo[] }
	| { t: "command-output"; reqId: number; text: string; level?: "warning" }
	/** Terminal reply; `error` is set when the command was refused or failed. */
	| { t: "command-end"; reqId: number; error?: string };

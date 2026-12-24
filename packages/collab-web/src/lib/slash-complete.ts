/** Slash-command completion for the web composer, computed from the list the host sends. */
import type { CollabCommandInfo } from "@oh-my-pi/pi-wire";

export interface SlashCompletion {
	/** Text the composer takes when this row is accepted. */
	insert: string;
	label: string;
	hint?: string;
	description?: string;
	/** Where a non-builtin command comes from. */
	source?: string;
}

export interface SlashCompletions {
	items: readonly SlashCompletion[];
	/** The typed text already is a complete invocation: Enter runs it instead of taking the first row. */
	exact: boolean;
}

const NONE: SlashCompletions = { items: [], exact: true };
const MAX_ITEMS = 200;
const SOURCE_LABEL: Partial<Record<CollabCommandInfo["source"], string>> = {
	skill: "skill",
	extension: "extension",
	custom: "custom",
	mcp_prompt: "MCP",
	file: "file",
};

/** Lower is better; undefined when the command does not match. */
function rank(command: CollabCommandInfo, query: string): number | undefined {
	const name = command.name.toLowerCase();
	if (name === query) return 0;
	if (command.aliases?.some(alias => alias.toLowerCase() === query)) return 1;
	if (name.startsWith(query)) return 2;
	if (command.aliases?.some(alias => alias.toLowerCase().startsWith(query))) return 3;
	if (name.includes(query)) return 4;
	if (query.length > 2 && command.description?.toLowerCase().includes(query)) return 5;
	return undefined;
}

export function completeSlash(text: string, commands: readonly CollabCommandInfo[]): SlashCompletions {
	const nameOnly = /^\/(\S*)$/.exec(text);
	if (nameOnly) {
		const query = nameOnly[1]!.toLowerCase();
		const ranked: { command: CollabCommandInfo; score: number }[] = [];
		for (const command of commands) {
			const score = rank(command, query);
			if (score !== undefined) ranked.push({ command, score });
		}
		ranked.sort((a, b) => a.score - b.score);
		return {
			exact: ranked.length === 0 || ranked[0]!.score <= 1,
			items: ranked.slice(0, MAX_ITEMS).map(({ command }) => ({
				insert: `/${command.name}${command.hint || command.subcommands?.length ? " " : ""}`,
				label: `/${command.name}`,
				hint: command.hint,
				description: command.description,
				source: SOURCE_LABEL[command.source],
			})),
		};
	}
	const withArgument = /^\/(\S+)[ \t]+(\S*)$/.exec(text);
	if (!withArgument) return NONE;
	const name = withArgument[1]!.toLowerCase();
	const query = withArgument[2]!.toLowerCase();
	const command = commands.find(
		candidate =>
			candidate.name.toLowerCase() === name || candidate.aliases?.some(alias => alias.toLowerCase() === name),
	);
	if (!command) return NONE;
	const matches = command.subcommands?.filter(sub => sub.name.toLowerCase().startsWith(query)) ?? [];
	return {
		// A bare `/goal ` is a complete invocation; its subcommands are only an offer.
		exact: matches.length === 0 || query === "" || matches.some(sub => sub.name.toLowerCase() === query),
		items: matches.map(sub => ({
			insert: `/${withArgument[1]} ${sub.name}${sub.usage ? " " : ""}`,
			label: sub.name,
			hint: sub.usage,
			description: sub.description,
		})),
	};
}

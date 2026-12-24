/** The data behind a guest's model, session, history and settings panels, read from this host's live session. */
import type {
	CollabQueryMap,
	CollabSessionChoice,
	CollabSetting,
	CollabSettingValue,
	CollabTreeRow,
} from "@oh-my-pi/pi-wire";
import {
	editedValues,
	getSettingDef,
	getSettingsForTab,
	offeredOptions,
	SETTING_TABS,
	type SettingDef,
	type SettingsHost,
} from "../config/settings-defs";
import { createSettingsHost } from "../config/settings-ui";
import type { InteractiveModeContext } from "../modes/types";
import { joinTextContent } from "../modes/view-model/overlays/tree-entry-labels";
import type { SessionEntry, SessionTreeNode } from "../session/session-entries";
import { listRecentSessions } from "../session/session-listing";
import { cfgDefaultThinkingLevel } from "../session/settings";
import { isUserRequestEntry } from "../session/transcript/transcript-entry";
import { parseConfiguredThinkingLevel } from "../thinking/levels";

type Result<K extends keyof CollabQueryMap> = CollabQueryMap[K]["result"];

const MAX_SESSIONS = 200;
const MAX_TREE_ROWS = 2000;
const MAX_ROW_TEXT = 240;

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim().slice(0, MAX_ROW_TEXT);
}

export function guestModels({ session }: InteractiveModeContext): Result<"models"> {
	const { model } = session;
	return {
		models: session.getAvailableModels().map(({ provider, id, name }) => ({
			selector: `${provider}/${id}`,
			name: name || id,
			provider,
		})),
		current: model && `${model.provider}/${model.id}`,
		efforts: model?.reasoning ? session.getAvailableEffortSelectors() : [],
		effort: session.configuredThinkingLevel(),
	};
}

export async function guestSessions(ctx: InteractiveModeContext, all: boolean): Promise<Result<"sessions">> {
	const { sessionManager } = ctx;
	const current = sessionManager.getSessionId();
	const recent = await listRecentSessions({
		limit: MAX_SESSIONS,
		sessionDir: all ? undefined : sessionManager.getSessionDir(),
	});
	return {
		sessions: recent.map((info): CollabSessionChoice => ({
			id: info.id,
			title: oneLine(info.title || info.firstMessage) || "Untitled",
			cwd: info.cwd,
			modified: info.modified.getTime(),
			lastPrompt: info.lastPrompt && oneLine(info.lastPrompt),
			current: info.id === current,
		})),
	};
}

function treeRow(entry: SessionEntry): Pick<CollabTreeRow, "kind" | "text"> | undefined {
	if (entry.type === "compaction") return { kind: "summary", text: "Context compacted" };
	if (entry.type === "branch_summary") return { kind: "summary", text: oneLine(entry.summary) };
	const user = isUserRequestEntry(entry);
	if (!user && !(entry.type === "message" && entry.message.role === "assistant")) return undefined;
	const content =
		entry.type === "custom_message"
			? entry.content
			: entry.type === "message" && "content" in entry.message
				? entry.message.content
				: "";
	const text = oneLine(joinTextContent(content, MAX_ROW_TEXT * 4));
	if (user) return { kind: "user", text: text || "(image)" };
	// A reply that only calls tools says nothing to pick it by.
	return text ? { kind: "assistant", text } : undefined;
}

/** Each fork's side branches come first, one level deeper; the line that went on last keeps its depth. */
export function guestTree({ sessionManager }: InteractiveModeContext): Result<"tree"> {
	const active = new Set<string>();
	for (const entry of sessionManager.getBranch()) active.add(entry.id);
	// Parents come before their children, so walking back settles which subtrees hold a row at all:
	// usage records and the like hang off nearly every reply and are no forks.
	const roots = sessionManager.getTree();
	const order = [...roots];
	for (let index = 0; index < order.length; index++) for (const child of order[index]!.children) order.push(child);
	const texts = new Map<SessionTreeNode, ReturnType<typeof treeRow>>();
	const shown = (node: SessionTreeNode): boolean => texts.has(node);
	for (const node of order.reverse()) {
		const row = treeRow(node.entry);
		if (row || node.children.some(shown)) texts.set(node, row);
	}
	const rows: CollabTreeRow[] = [];
	const stack: { node: SessionTreeNode; depth: number }[] = [];
	const push = (nodes: readonly SessionTreeNode[], depth: number): void => {
		const branches = nodes.filter(shown);
		const last = branches.length - 1;
		for (let index = last; index >= 0; index--) {
			stack.push({ node: branches[index]!, depth: index === last ? depth : depth + 1 });
		}
	};
	push(roots, 0);
	for (let next = stack.pop(); next; next = stack.pop()) {
		const { node, depth } = next;
		const row = texts.get(node);
		if (row) rows.push({ id: node.entry.id, ...row, depth, active: active.has(node.entry.id), label: node.label });
		push(node.children, depth);
	}
	const omitted = Math.max(0, rows.length - MAX_TREE_ROWS);
	return { rows: omitted ? rows.slice(omitted) : rows, omitted };
}

/** The part of `def` a guest can edit; undefined for credentials and for editors only the terminal has. */
function guestSetting(def: SettingDef, host: SettingsHost): CollabSetting | undefined {
	if (def.condition?.() === false) return undefined;
	const { path, tab, group, label, description, warning } = def;
	const base = { path, tab, group, label, description, warning };
	const value = host.get(path);
	switch (def.type) {
		case "boolean":
			return { ...base, kind: "boolean", value: value === true };
		case "enum":
			return {
				...base,
				kind: "choice",
				options: def.values.map(choice => ({ value: choice, label: choice })),
				value: value === undefined ? null : String(value),
			};
		case "submenu":
			// Choices the terminal computes when it opens the editor are not known here.
			if (def.options.length === 0) return undefined;
			return {
				...base,
				kind: "choice",
				options: def.options.map(option => ({
					value: option.value,
					label: option.label,
					description: option.description,
				})),
				value: value === undefined ? null : String(value),
			};
		case "multiselect":
			return {
				...base,
				kind: "multi",
				options: offeredOptions(def).map(option => ({
					value: option.value,
					label: option.label,
					description: option.description,
				})),
				value: Array.isArray(value) ? value.map(String) : [],
			};
		case "text":
			// Records and JSON lists can carry headers and keys nobody marked as credentials.
			if (def.secret || def.schemaType !== "string") return undefined;
			return { ...base, kind: "text", value: typeof value === "string" ? value : null };
		default:
			return undefined;
	}
}

function listSettings(host: SettingsHost): Result<"settings"> {
	const settings: CollabSetting[] = [];
	for (const tab of SETTING_TABS) {
		for (const def of getSettingsForTab(host.entries, tab)) {
			const setting = guestSetting(def, host);
			if (setting) settings.push(setting);
		}
	}
	return { settings };
}

export function guestSettings(): Result<"settings"> {
	return listSettings(createSettingsHost());
}

/** The value to store for a guest's edit, checked against what the panel offers. */
function storedValue(def: SettingDef, setting: CollabSetting, value: CollabSettingValue, current: unknown): unknown {
	const offers = (choice: string): boolean => setting.options?.some(option => option.value === choice) === true;
	switch (setting.kind) {
		case "boolean":
			if (typeof value === "boolean") return value;
			break;
		case "choice":
			if (typeof value === "string" && offers(value)) return def.schemaType === "number" ? Number(value) : value;
			break;
		case "multi":
			if (def.type === "multiselect" && Array.isArray(value) && value.every(offers))
				return editedValues(def, current, value);
			break;
		case "text":
			if (typeof value === "string") return value;
			break;
	}
	throw new Error(`That is not a valid value for ${setting.label}.`);
}

export function setGuestSetting(
	ctx: InteractiveModeContext,
	path: string,
	value: CollabSettingValue | null,
): Result<"set-setting"> {
	const host = createSettingsHost();
	const def = getSettingDef(host.entries, path);
	const setting = def && guestSetting(def, host);
	if (!setting) throw new Error("This setting can only be changed in the host terminal.");
	if (value === null) host.unset(path);
	else host.set(path, storedValue(def, setting, value, host.get(path)));
	// The default level also applies to the open session, as it does from the terminal's settings.
	if (path === cfgDefaultThinkingLevel.id) {
		const level = parseConfiguredThinkingLevel(String(host.get(path)));
		if (level !== undefined && level !== ctx.session.configuredThinkingLevel()) ctx.session.setThinkingLevel(level);
	}
	return listSettings(host);
}

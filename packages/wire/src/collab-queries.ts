/**
 * Requests a collab guest makes of its host outside the conversation: an optional v3 extension, announced by
 * `welcome.queries`.
 *
 * One request, one targeted reply. Kinds are independent: a host answers an unknown kind with an error, so either
 * side can learn new ones without a protocol bump. Every kind but `image` needs a link that may write.
 */
import type { ImageContent } from "./index";

export interface CollabModelChoice {
	/** What `/switch` takes. */
	selector: string;
	name: string;
	provider: string;
}

export interface CollabSessionChoice {
	id: string;
	title: string;
	cwd: string;
	/** Epoch milliseconds of the last write. */
	modified: number;
	/** The last prompt, when the listing read that far. */
	lastPrompt?: string;
	current: boolean;
}

/** One request, reply or summary of the session's history, in display order. */
export interface CollabTreeRow {
	id: string;
	kind: "user" | "assistant" | "summary";
	text: string;
	/** How many forks this row's branch is away from the line that went on last. */
	depth: number;
	/** On the branch the conversation is on now. */
	active: boolean;
	label?: string;
}

export interface CollabSettingOption {
	value: string;
	label: string;
	description?: string;
}

export interface CollabSetting {
	path: string;
	tab: string;
	group?: string;
	label: string;
	description: string;
	warning?: string;
	/** `choice` and `multi` pick from `options`. */
	kind: "boolean" | "choice" | "multi" | "text";
	options?: CollabSettingOption[];
	value: CollabSettingValue | null;
}

export type CollabSettingValue = boolean | string | string[];

/** Every kind with its request fields and its result. */
export interface CollabQueryMap {
	/** An image file on the host that a reply of this session embeds, by the path the reply names. */
	image: { request: { src: string }; result: { data: string; mimeType: string } };
	models: {
		request: Record<never, never>;
		result: { models: CollabModelChoice[]; current?: string; efforts: string[]; effort?: string };
	};
	/** This folder's sessions, newest first; `all` spans every folder. */
	sessions: { request: { all?: boolean }; result: { sessions: CollabSessionChoice[] } };
	tree: { request: Record<never, never>; result: { rows: CollabTreeRow[]; omitted: number } };
	/** Continue from an earlier row. A user request comes back as the draft it was. */
	rewind: { request: { entryId: string }; result: { draft: string; images: ImageContent[] } };
	settings: { request: Record<never, never>; result: { settings: CollabSetting[] } };
	/** `null` removes the host's saved value. Answers with the settings as they are now. */
	"set-setting": {
		request: { path: string; value: CollabSettingValue | null };
		result: { settings: CollabSetting[] };
	};
	/** A side question the main conversation never sees; the answer also streams as `query-delta`. */
	btw: {
		request: { thread: string; question: string; history: { question: string; answer: string }[] };
		result: { answer: string };
	};
}

export type CollabQueryKind = keyof CollabQueryMap;
export type CollabQuery = { [K in CollabQueryKind]: { kind: K } & CollabQueryMap[K]["request"] }[CollabQueryKind];
export type CollabQueryResult = CollabQueryMap[CollabQueryKind]["result"];

export type CollabQueryGuestFrame =
	| { t: "query"; reqId: number; query: CollabQuery }
	/** The guest no longer waits; the host stops work still running for it. */
	| { t: "query-cancel"; reqId: number };
export type CollabQueryHostFrame =
	| { t: "query-delta"; reqId: number; text: string }
	/** `result` or `error` is set, never both. */
	| { t: "query-result"; reqId: number; result?: CollabQueryResult; error?: string };

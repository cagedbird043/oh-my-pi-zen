/**
 * Answers a collab guest's requests to this host (see `collab-queries.ts` in pi-wire).
 *
 * A read-only guest sees no more than the session itself shows: it may only ask for images a reply embeds.
 */
import * as fs from "node:fs/promises";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import type { CollabQuery, CollabQueryMap, CollabQueryResult } from "@oh-my-pi/pi-wire";
import type { InteractiveModeContext } from "../modes/types";
import { runBtwTurn } from "../session/btw-turn";
import { embedLink, parseEmbed } from "../ui/transcript/figures/embed";
import { readImageHeaderDimensions } from "../utils/image-resize";
import { withHostFeedback } from "./command-feedback";
import { guestModels, guestSessions, guestSettings, guestTree, setGuestSetting } from "./guest-panels";

/** Base64 and the seal must still fit one relay frame. */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const EMBED_TAG = /<img\b[^>]*>/gi;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))/g;

function replyEmbeds(message: AssistantMessage, src: string): boolean {
	for (const block of message.content) {
		if (block.type !== "text") continue;
		for (const [tag] of block.text.matchAll(EMBED_TAG)) if (parseEmbed(tag)?.src === src) return true;
		for (const [, quoted, bare] of block.text.matchAll(MARKDOWN_IMAGE)) if ((quoted ?? bare) === src) return true;
	}
	return false;
}

/** Whether a reply of this session, the one still streaming included, embeds `src`. */
function sessionEmbeds(ctx: InteractiveModeContext, src: string): boolean {
	if (ctx.streamingMessage && replyEmbeds(ctx.streamingMessage, src)) return true;
	return ctx.sessionManager
		.getEntries()
		.some(entry => entry.type === "message" && entry.message.role === "assistant" && replyEmbeds(entry.message, src));
}

async function embeddedImage(ctx: InteractiveModeContext, src: string): Promise<CollabQueryResult> {
	const link = embedLink(src, ctx.sessionManager.getCwd());
	if (!link || !("file" in link) || !sessionEmbeds(ctx, src)) throw new Error("is not an image of this session");
	const stats = await fs.stat(link.file).catch(() => undefined);
	if (!stats?.isFile()) throw new Error("was not found on the host");
	if (stats.size > MAX_IMAGE_BYTES) throw new Error("is too large to send");
	const bytes = await fs.readFile(link.file);
	const mimeType =
		readImageHeaderDimensions(bytes)?.mimeType ??
		(/^\s*(?:<\?xml|<svg|<!--|<!DOCTYPE svg)/i.test(bytes.subarray(0, 256).toString()) &&
		/<svg[\s>]/i.test(bytes.toString())
			? "image/svg+xml"
			: undefined);
	if (!mimeType) throw new Error("is not an image");
	return { data: bytes.toString("base64"), mimeType };
}

async function rewind(ctx: InteractiveModeContext, entryId: string): Promise<CollabQueryMap["rewind"]["result"]> {
	let failure: string | undefined;
	const draft = await withHostFeedback(
		(level, message) => {
			if (level === "error") failure = message;
		},
		() => ctx.rewindForGuest(entryId),
	);
	if (failure !== undefined) throw new Error(failure);
	return draft;
}

async function sideQuestion(
	{ session }: InteractiveModeContext,
	{ thread, question, history }: CollabQueryMap["btw"]["request"],
	{ signal, delta }: GuestQueryPort,
): Promise<CollabQueryResult> {
	const at = Date.now();
	const { replyText } = await runBtwTurn(session, {
		question,
		history: history.map(turn => ({ ...turn, status: "complete", createdAt: at, updatedAt: at })),
		conversationKey: `collab-btw:${thread}`,
		onTextDelta: delta,
		signal,
	});
	return { answer: replyText };
}

/** The guest a query came from. */
export interface GuestQueryPort {
	readonly canWrite: boolean;
	/** Aborts when the guest leaves or stops waiting. */
	readonly signal: AbortSignal;
	/** Streams part of the answer ahead of the result. */
	delta(text: string): void;
}

/** @throws Error whose message the guest shows. */
export async function answerGuestQuery(
	ctx: InteractiveModeContext,
	query: CollabQuery,
	port: GuestQueryPort,
): Promise<CollabQueryResult> {
	if (query.kind === "image") return embeddedImage(ctx, query.src);
	if (!port.canWrite) throw new Error("This link is read-only.");
	switch (query.kind) {
		case "models":
			return guestModels(ctx);
		case "sessions":
			return guestSessions(ctx, query.all === true);
		case "tree":
			return guestTree(ctx);
		case "rewind":
			return rewind(ctx, query.entryId);
		case "settings":
			return guestSettings();
		case "set-setting":
			return setGuestSetting(ctx, query.path, query.value);
		case "btw":
			return sideQuestion(ctx, query, port);
		default:
			throw new Error("This host does not know that request; update omp there.");
	}
}

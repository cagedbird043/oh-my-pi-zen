/**
 * Rich blocks of a reply for the web transcript: `:::name` directives, `> [!KIND]` alerts, `<details>` folds and
 * inline tags parse exactly as in the terminal; this module only says what markup they become. Embeds become inert
 * placeholders here and are filled in by `./embeds`, so parsing a reply never makes the browser fetch anything.
 */
import {
	alertExtension,
	DIRECTIVES,
	type DirectiveToken,
	detailsExtension,
	directiveExtension,
	INLINE_TAGS,
	type InlineTagToken,
	inlineTagExtension,
} from "@oh-my-pi/pi-tui/text/markdown/directives";
import type { Parser, Token, TokenizerAndRendererExtension, Tokens } from "@oh-my-pi/pi-utils/marked";
import { escapeHtml } from "../lib/format";

const STEP_MARKER = /^((?:\s*<p>)?)(✓|✔|✗|✘|\[!\]|○)\s+/;
const STEP_STATUS: Record<string, string> = { "✓": "done", "✔": "done", "✗": "fail", "✘": "fail", "[!]": "warn" };
const ARROW = /\s(?:→|-&gt;)\s/;
const NUMBER_WITH_UNIT = /^([-+]?\d+(?:\.\d+)?)(.*)$/s;
/** One whole `<img>` or `<iframe>` tag. */
const EMBED = /^<(img|iframe)\b[^>]*>(?:\s*<\/iframe>)?$/i;

const htmlText = (html: string): string => html.replace(/<[^>]*>/g, "").trim();
const isList = (token: Token): token is Tokens.List => token.type === "list";
/** An item's blocks without its task checkbox, which steps show as their own marker. */
const itemHtml = (parser: Parser, item: Tokens.ListItem): string =>
	parser.parse(item.tokens.filter(token => token.type !== "checkbox"));

function stepsHtml(parser: Parser, list: Tokens.List): string {
	const items = list.items.map(item => {
		let status = item.checked ? "done" : "todo";
		const html = itemHtml(parser, item).replace(STEP_MARKER, (_match, open: string, marker: string) => {
			status = STEP_STATUS[marker] ?? "todo";
			return open;
		});
		return `<li class="rx-step rx-step-${status}"><div>${html}</div></li>`;
	});
	return `<ol class="rx-steps">${items.join("")}</ol>`;
}

/** Percent change between two values with the same unit; empty when there is none to state. */
function deltaHtml(before: string, after: string): string {
	const from = NUMBER_WITH_UNIT.exec(htmlText(before));
	const to = NUMBER_WITH_UNIT.exec(htmlText(after));
	if (!from || !to || from[2]!.trim() !== to[2]!.trim() || Number(from[1]) === 0) return "";
	const percent = Math.round(((Number(to[1]) - Number(from[1])) / Number(from[1])) * 100);
	return percent === 0 ? "" : ` <span class="rx-stat-delta">${percent < 0 ? "−" : "+"}${Math.abs(percent)}%</span>`;
}

function statsHtml(parser: Parser, list: Tokens.List): string {
	const tiles = list.items.map(item => {
		const html = itemHtml(parser, item)
			.replace(/^\s*<p>|<\/p>\s*$/g, "")
			.trim();
		const cut = html.lastIndexOf(" · ");
		const value = cut < 0 ? html : html.slice(0, cut);
		const label = cut < 0 ? "" : `<div class="rx-stat-label">${html.slice(cut + 3)}</div>`;
		const arrow = ARROW.exec(value);
		if (!arrow) return `<div class="rx-stat"><div class="rx-stat-value">${value}</div>${label}</div>`;
		const before = value.slice(0, arrow.index);
		const after = value.slice(arrow.index + arrow[0].length);
		return `<div class="rx-stat"><div class="rx-stat-value"><span class="rx-stat-before">${before} →</span> ${after}${deltaHtml(before, after)}</div>${label}</div>`;
	});
	return `<div class="rx-stats">${tiles.join("")}</div>`;
}

function treeHtml(parser: Parser, list: Tokens.List): string {
	const items = list.items.map(item => {
		const name = parser.parse(item.tokens.filter(token => !isList(token)));
		const children = item.tokens.filter(isList);
		const directory = children.length > 0 || htmlText(name).endsWith("/");
		return `<li class="${directory ? "rx-dir" : "rx-file"}">${name}${children.map(child => treeHtml(parser, child)).join("")}</li>`;
	});
	return `<ul class="rx-tree">${items.join("")}</ul>`;
}

/** Lists directly in the body take the block's own look; other blocks render as usual. */
function bodyWithLists(parser: Parser, token: DirectiveToken, listHtml: typeof stepsHtml): string {
	return token.tokens.map(child => (isList(child) ? listHtml(parser, child) : parser.parse([child]))).join("");
}

function directiveHtml(parser: Parser, token: DirectiveToken): string {
	const { kind, label, tone } = DIRECTIVES[token.name];
	const title = token.titleTokens.length > 0 ? parser.parseInline(token.titleTokens) : escapeHtml(label);
	switch (kind) {
		case "callout":
			return `<div class="rx-callout rx-tone-${tone}"><div class="rx-callout-title">${title}</div>${parser.parse(token.tokens)}</div>\n`;
		case "fold":
			return `<details class="rx-fold"><summary>${title}</summary><div class="rx-fold-body">${parser.parse(token.tokens)}</div></details>\n`;
		case "tabs": {
			const tabs = token.tokens.filter((child): child is Token & DirectiveToken => child.type === "directive");
			const heads = tabs.map((tab, index) => {
				const head = tab.titleTokens.length > 0 ? parser.parseInline(tab.titleTokens) : `Tab ${index + 1}`;
				return `<button type="button" role="tab" aria-selected="${index === 0}" data-rx="tab">${head}</button>`;
			});
			const panels = tabs.map(
				(tab, index) =>
					`<div role="tabpanel" class="rx-tabpanel"${index === 0 ? "" : " hidden"}>${parser.parse(tab.tokens)}</div>`,
			);
			return `<div class="rx-tabs"><div class="rx-tablist" role="tablist">${heads.join("")}</div>${panels.join("")}</div>\n`;
		}
		case "columns":
		case "cards":
			return `<div class="rx-${kind}">${parser.parse(token.tokens)}</div>\n`;
		// A lone tab is a card: there is nothing to switch to.
		case "tab":
		case "column":
		case "card": {
			const head = token.titleTokens.length > 0 ? `<div class="rx-card-title">${title}</div>` : "";
			return `<div class="${kind === "column" ? "rx-column" : "rx-card"}">${head}${parser.parse(token.tokens)}</div>\n`;
		}
		case "steps":
			return `${bodyWithLists(parser, token, stepsHtml)}\n`;
		case "stats":
			return `${bodyWithLists(parser, token, statsHtml)}\n`;
		case "tree":
			return `${bodyWithLists(parser, token, treeHtml)}\n`;
	}
}

export const richExtensions: TokenizerAndRendererExtension[] = [
	directiveExtension,
	alertExtension,
	detailsExtension,
	inlineTagExtension,
	{
		name: "directive",
		renderer(token) {
			return directiveHtml(this.parser, token as unknown as DirectiveToken);
		},
	},
	{
		name: "tag",
		renderer(token) {
			const { label, tone } = INLINE_TAGS[(token as unknown as InlineTagToken).name]!;
			return `<span class="rx-tag rx-tone-${tone}">${label}</span>`;
		},
	},
];

/** Inert placeholder for a reply's `<img>` or `<iframe>`; undefined for any other HTML. */
export function embedHtml(html: string): string | undefined {
	const source = html.trim();
	return EMBED.test(source) ? `<span class="rx-embed" data-embed="${escapeHtml(source)}"></span>` : undefined;
}

/** Inert placeholder for a Markdown image. */
export function imageHtml({ href, text }: Tokens.Image): string {
	return `<span class="rx-embed" data-src="${escapeHtml(href)}" data-label="${escapeHtml(text)}"></span>`;
}

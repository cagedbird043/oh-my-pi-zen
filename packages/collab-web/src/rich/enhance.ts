/**
 * Brings rendered Markdown to life: highlighted code with a copy button, figures, charts under tables, embeds.
 * Each top-level node is changed in place or replaced one for one, so a streaming reply can keep counting its nodes.
 */
import { getHljs, languageFromPath } from "../tool-render/util";
import { allowEmbed, fillEmbed } from "./embeds";
import { type DrawnFigure, drawFigure, drawnFigure, type FigureKind } from "./figures";
import { onThemeChange } from "./palette";
import "./rich.css";

/** Longest code block highlighted: the open tail of a reply is highlighted again on every streamed frame. */
const MAX_LIVE_HIGHLIGHT = 12_000;
const MAX_HIGHLIGHT = 200_000;

const ICON = {
	copy: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.8"/><path d="M10.5 3.6A1.6 1.6 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5a1.6 1.6 0 0 0 1.1 1.5"/></svg>',
	done: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m3 8.5 3.2 3.2L13 5"/></svg>',
	code: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5l3.5 3.5-3.5 3.5"/></svg>',
};

/** What each figure element draws, to draw it again when the theme changes. */
const figureSources = new WeakMap<HTMLElement, { kind: FigureKind; source: string }>();

const fenceLanguage = (code: Element): string =>
	/(?:^|\s)language-(\S+)/.exec(code.className)?.[1]?.toLowerCase() ?? "";

function highlight(code: Element, language: string, live: boolean): void {
	const hljs = getHljs();
	const text = code.textContent;
	if (!hljs || !language || text.length > (live ? MAX_LIVE_HIGHLIGHT : MAX_HIGHLIGHT)) return;
	const known = hljs.getLanguage(language) ? language : languageFromPath(`x.${language}`);
	if (known && hljs.getLanguage(known)) {
		code.innerHTML = hljs.highlight(text, { language: known, ignoreIllegals: true }).value;
	}
}

function wrapCode(pre: Element, language: string): HTMLElement {
	const block = document.createElement("div");
	block.className = "rx-code";
	const bar = document.createElement("div");
	bar.className = "rx-code-bar";
	if (language) {
		const label = document.createElement("span");
		label.className = "rx-code-lang";
		label.textContent = language;
		bar.append(label);
	}
	const copy = document.createElement("button");
	copy.type = "button";
	copy.dataset.rx = "copy";
	copy.title = "copy";
	copy.setAttribute("aria-label", "copy code");
	copy.innerHTML = ICON.copy;
	bar.append(copy);
	pre.replaceWith(block);
	block.append(bar, pre);
	return block;
}

function setFigure(element: HTMLElement, figure: DrawnFigure): void {
	let image = element.querySelector<HTMLImageElement>(":scope > img");
	if (!image) {
		image = document.createElement("img");
		image.dataset.rx = "zoom";
		element.prepend(image);
	}
	image.alt = figure.label || "figure";
	image.width = figure.width;
	image.height = figure.height;
	image.src = figure.url;
}

/** Shows `kind`'s drawing of `source` through `show`, now if it is known, else once drawn. */
function whenDrawn(kind: FigureKind, source: string, show: (figure: DrawnFigure) => void): void {
	const known = drawnFigure(kind, source);
	if (known) show(known);
	if (known !== undefined) return;
	void drawFigure(kind, source).then(figure => figure && show(figure));
}

function enhanceCode(pre: HTMLElement, live: boolean): void {
	const code = pre.querySelector(":scope > code");
	if (!code || pre.parentElement?.classList.contains("rx-code")) return;
	const language = fenceLanguage(code);
	const source = code.textContent;
	highlight(code, language, live);
	const block = wrapCode(pre, language);
	if (live || (language !== "svg" && language !== "mermaid")) return;
	whenDrawn(language, source, drawing => {
		const figure = document.createElement("figure");
		figure.className = "rx-figure";
		figureSources.set(figure, { kind: language, source });
		setFigure(figure, drawing);
		const toggle = document.createElement("button");
		toggle.type = "button";
		toggle.dataset.rx = "source";
		toggle.title = "show source";
		toggle.setAttribute("aria-label", "show source");
		toggle.innerHTML = ICON.code;
		block.classList.add("rx-code-figure");
		block.querySelector(".rx-code-bar")!.prepend(toggle);
		block.append(figure);
	});
}

function enhanceTable(table: HTMLTableElement, live: boolean): void {
	if (table.parentElement?.classList.contains("rx-table")) return;
	const block = document.createElement("div");
	block.className = "rx-table";
	table.replaceWith(block);
	const scroller = document.createElement("div");
	scroller.className = "rx-table-scroll";
	scroller.append(table);
	block.append(scroller);
	if (live || table.rows.length < 3) return;
	const source = JSON.stringify([...table.rows].map(row => [...row.cells].map(cell => cell.textContent)));
	whenDrawn("chart", source, drawing => {
		const figure = document.createElement("figure");
		figure.className = "rx-figure rx-chart";
		figureSources.set(figure, { kind: "chart", source });
		setFigure(figure, drawing);
		block.append(figure);
	});
}

export function enhance(nodes: readonly Node[], live: boolean): void {
	for (const node of nodes) {
		if (!(node instanceof HTMLElement)) continue;
		// Placeholders first: collected before any node is moved.
		const embeds = node.querySelectorAll<HTMLElement>(".rx-embed");
		const tables = node.querySelectorAll<HTMLTableElement>("table");
		const blocks = node.querySelectorAll<HTMLElement>("pre");
		if (node.matches(".rx-embed")) fillEmbed(node);
		for (const embed of embeds) fillEmbed(embed);
		if (node instanceof HTMLTableElement) enhanceTable(node, live);
		for (const table of tables) enhanceTable(table, live);
		if (node.matches("pre")) enhanceCode(node, live);
		for (const pre of blocks) enhanceCode(pre, live);
	}
}

function zoom(image: HTMLImageElement): void {
	const dialog = document.createElement("dialog");
	dialog.className = "rx-zoom";
	const large = document.createElement("img");
	large.src = image.src;
	large.alt = image.alt;
	if (image.closest(".rx-figure")) large.style.width = `${Math.max(image.width, image.naturalWidth)}px`;
	dialog.append(large);
	dialog.onclick = () => dialog.close();
	dialog.onclose = () => dialog.remove();
	document.body.append(dialog);
	dialog.showModal();
}

function selectTab(tab: HTMLElement): void {
	const list = tab.parentElement!;
	const index = [...list.children].indexOf(tab);
	for (const other of list.children) other.setAttribute("aria-selected", String(other === tab));
	const panels = [...list.parentElement!.children].slice(1);
	panels.forEach((panel, at) => panel.toggleAttribute("hidden", at !== index));
}

async function copyCode(button: HTMLElement): Promise<void> {
	const text = button.closest(".rx-code")?.querySelector("pre")?.textContent ?? "";
	await navigator.clipboard.writeText(text.replace(/\n$/, ""));
	button.innerHTML = ICON.done;
	setTimeout(() => {
		button.innerHTML = ICON.copy;
	}, 1_200);
}

/** Page-wide behavior; markup is re-created as replies stream, so clicks are handled at the document. */
export function startRichContent(): void {
	document.addEventListener("click", event => {
		const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-rx]") : null;
		if (!target) return;
		switch (target.dataset.rx) {
			case "copy":
				copyCode(target).catch(() => {
					target.title = "copying was blocked by the browser";
				});
				break;
			case "tab":
				selectTab(target);
				break;
			case "source":
				target.closest(".rx-code")?.classList.toggle("rx-show-source");
				break;
			case "embed": {
				const placeholder = target.closest<HTMLElement>(".rx-embed");
				if (placeholder) allowEmbed(placeholder);
				break;
			}
			case "zoom":
				if (target instanceof HTMLImageElement) zoom(target);
				break;
		}
	});
	onThemeChange(() => {
		for (const figure of document.querySelectorAll<HTMLElement>(".rx-figure")) {
			const drawn = figureSources.get(figure);
			if (drawn) whenDrawn(drawn.kind, drawn.source, drawing => setFigure(figure, drawing));
		}
	});
}

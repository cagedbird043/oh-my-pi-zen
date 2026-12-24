/**
 * Figures of a reply: `svg` and `mermaid` code blocks and the charts of tables. Every figure is shown as an `<img>`
 * of a self-contained SVG, never as inline markup: an image document runs no script and loads nothing.
 */
import { isDarkTheme, readPalette } from "./palette";

export type FigureKind = "svg" | "mermaid" | "chart";

export interface DrawnFigure {
	url: string;
	width: number;
	height: number;
	label: string;
}

const MAX_CACHED = 200;
const VAR_REFERENCE = /var\(\s*--([\w-]+)\s*(?:,\s*([^)]*))?\)/g;

/** Null: this source draws nothing (a table without a chart, a broken diagram). */
const drawn = new Map<string, DrawnFigure | null>();
const drawing = new Map<string, Promise<DrawnFigure | null>>();

const cacheKey = (kind: FigureKind, source: string): string => `${kind}:${isDarkTheme()}:${source}`;

/** The figure if it was drawn before in this theme; undefined when it still has to be. */
export function drawnFigure(kind: FigureKind, source: string): DrawnFigure | null | undefined {
	return drawn.get(cacheKey(kind, source));
}

function toFigure(source: string): DrawnFigure | null {
	const palette = readPalette();
	const themed = source.replace(
		VAR_REFERENCE,
		(_match, name: string, fallback: string | undefined) => palette[name] || fallback?.trim() || palette.fg!,
	);
	const root = new DOMParser().parseFromString(themed, "image/svg+xml").documentElement;
	// A parse error replaces the root (Firefox) or nests a <parsererror> (Chromium, Safari).
	if (root.localName !== "svg" || root.getElementsByTagName("parsererror").length > 0) return null;
	const [, , boxWidth, boxHeight] = (root.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
	const stated = (name: string): number | undefined => {
		const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/.exec(root.getAttribute(name) ?? "");
		return match ? Number(match[1]) : undefined;
	};
	const width = stated("width") ?? (boxWidth || 300);
	const height = stated("height") ?? (boxWidth && boxHeight ? (width * boxHeight) / boxWidth : 150);
	root.setAttribute("width", String(width));
	root.setAttribute("height", String(height));
	if (!root.hasAttribute("color")) root.setAttribute("color", palette.fg!);
	if (!root.hasAttribute("font-family")) root.setAttribute("font-family", "system-ui, sans-serif");
	const label = root.getAttribute("aria-label") ?? root.querySelector("title")?.textContent ?? "";
	return {
		url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(root))}`,
		width,
		height,
		label,
	};
}

async function draw(kind: FigureKind, source: string): Promise<DrawnFigure | null> {
	if (kind === "svg") {
		// HTML-style sources often omit the namespace an image document needs.
		return toFigure(
			/<svg[^>]*\sxmlns\s*=/i.test(source)
				? source
				: source.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"'),
		);
	}
	if (kind === "chart") {
		const { chartSvg } = await import("./chart");
		const svg = chartSvg(JSON.parse(source) as string[][]);
		return svg === undefined ? null : toFigure(svg);
	}
	const { mermaidSvg } = await import("./mermaid");
	return toFigure(await mermaidSvg(source, readPalette(), isDarkTheme()));
}

/** Draws a figure, or returns the drawing already made or in progress. Null when the source draws nothing. */
export function drawFigure(kind: FigureKind, source: string): Promise<DrawnFigure | null> {
	const key = cacheKey(kind, source);
	const known = drawn.get(key);
	if (known !== undefined) return Promise.resolve(known);
	let pending = drawing.get(key);
	if (!pending) {
		pending = draw(kind, source)
			.catch(() => null)
			.then(figure => {
				drawing.delete(key);
				if (drawn.size >= MAX_CACHED) drawn.delete(drawn.keys().next().value!);
				drawn.set(key, figure);
				return figure;
			});
		drawing.set(key, pending);
	}
	return pending;
}

/** Mermaid diagrams as standalone SVG; loaded, with only the diagram types used, when a reply first has one. */
import mermaid from "mermaid";
import type { FigurePalette } from "./palette";

let sequence = 0;

export async function mermaidSvg(source: string, palette: FigurePalette, dark: boolean): Promise<string> {
	mermaid.initialize({
		startOnLoad: false,
		securityLevel: "strict",
		suppressErrorRendering: true,
		theme: "base",
		fontFamily: "system-ui, sans-serif",
		// Labels as SVG text: an image document does not lay out embedded HTML reliably.
		htmlLabels: false,
		flowchart: { htmlLabels: false },
		themeVariables: {
			darkMode: dark,
			background: palette.surface,
			primaryColor: palette.surface,
			primaryTextColor: palette.fg,
			primaryBorderColor: palette.accent,
			secondaryColor: palette.surface,
			tertiaryColor: palette.surface,
			lineColor: palette.muted,
			textColor: palette.fg,
			fontSize: "14px",
			useGradient: false,
			dropShadow: "none",
		},
	});
	const { svg } = await mermaid.render(`rx-mermaid-${++sequence}`, source);
	return svg;
}

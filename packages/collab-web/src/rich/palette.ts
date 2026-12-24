/** Theme colors figures may name (`var(--fg)`, `currentColor`, `var(--c1)`…), read from the page's own tokens. */

/** Figure token → page variable. */
const TOKENS: Record<string, string> = {
	fg: "--fg",
	muted: "--fg-muted",
	border: "--border-strong",
	accent: "--accent",
	success: "--ok",
	warning: "--warn",
	error: "--err",
	surface: "--bg-raised",
	c1: "--rx-c1",
	c2: "--rx-c2",
	c3: "--rx-c3",
	c4: "--rx-c4",
	c5: "--rx-c5",
	c6: "--rx-c6",
};

export type FigurePalette = Readonly<Record<string, string>>;

export function readPalette(): FigurePalette {
	const styles = getComputedStyle(document.documentElement);
	const palette: Record<string, string> = {};
	for (const token in TOKENS) palette[token] = styles.getPropertyValue(TOKENS[token]!).trim();
	return palette;
}

export function isDarkTheme(): boolean {
	return getComputedStyle(document.documentElement).colorScheme.includes("dark");
}

/** Runs `listener` whenever the page switches between light and dark. */
export function onThemeChange(listener: () => void): void {
	new MutationObserver(listener).observe(document.documentElement, { attributeFilter: ["data-theme"] });
	matchMedia("(prefers-color-scheme: dark)").addEventListener("change", listener);
}

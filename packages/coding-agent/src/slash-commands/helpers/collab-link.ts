import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";

/** Scheme-less display form of a collab browser deep link, OSC 8 linked to it. */
export function collabBrowserLink(webLink: string, label?: string): string {
	const display = currentTheme().fg("accent", `\x1b[4m${label ?? webLink.replace(/^https?:\/\//, "")}\x1b[24m`);
	if (/[\x00-\x1f\x7f]/.test(webLink)) return display;
	return `\x1b]8;;${webLink}\x07${display}\x1b]8;;\x07`;
}

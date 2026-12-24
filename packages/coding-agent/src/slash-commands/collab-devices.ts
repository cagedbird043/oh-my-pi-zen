/** `/collab pair`, `/collab devices` and `/collab unpair`. */
import { errorMessage, formatAge } from "@oh-my-pi/pi-utils";
import { currentTheme } from "@oh-my-pi/pi-tui/theme/runtime";
import type { PairedDevice } from "../collab/devices/store";
import { cfgCollabAutoStart } from "../collab/settings";
import type { InteractiveModeContext } from "../modes/types";
import { collabBrowserLink } from "./helpers/collab-link";
import { CollabQrCode } from "../ui/transcript/figures/collab";

/** The device `query` names: by its number in the list, else by its name when only one has it. */
function findDevice(devices: readonly PairedDevice[], query: string): PairedDevice | undefined {
	if (/^\d+$/.test(query)) return devices[Number(query) - 1];
	const named = devices.filter(({ name }) => name.toLowerCase() === query.toLowerCase());
	return named.length === 1 ? named[0] : undefined;
}

function deviceList(devices: readonly PairedDevice[]): string {
	const theme = currentTheme();
	return devices
		.map(({ name, createdAt, push }, index) => {
			const age = formatAge(Math.round((Date.now() - createdAt) / 1000)) || "just now";
			return ` ${index + 1}. ${name} ${theme.fg("muted", `paired ${age}${push ? ", notifications on" : ""}`)}`;
		})
		.join("\n");
}

async function pair(ctx: InteractiveModeContext, relay: string): Promise<void> {
	const theme = currentTheme();
	const shared = cfgCollabAutoStart.get(ctx.settings) === "off" && !ctx.collabController.devices.paired;
	const link = await ctx.collabController.pairDevice(relay, ({ name }) => {
		ctx.showStatus(`Paired "${name}". Revoke it with /collab unpair.`, { dim: false });
	});
	ctx.showStatus(
		[
			`${theme.fg("success", "Open this on the phone or browser to pair:")} ${collabBrowserLink(link)}`,
			theme.fg(
				"muted",
				"It works once, for 10 minutes. The device can then open and control every omp session on this machine.",
			),
			...(shared
				? [
						theme.fg(
							"muted",
							"Sessions are shared for it as they start; running omp processes from before this version need a restart.",
						),
					]
				: []),
		].join("\n"),
		{ dim: false },
	);
	ctx.present(() => CollabQrCode({ url: link }));
}

async function unpair(ctx: InteractiveModeContext, query: string): Promise<void> {
	const { devices } = ctx.collabController;
	const device = findDevice(devices.list, query);
	if (!device) {
		const list = devices.list.length > 0 ? `\n${deviceList(devices.list)}` : "";
		ctx.showError(`Usage: /collab unpair <number or name>${list}`);
		return;
	}
	await devices.revoke(device);
	ctx.showStatus(`Unpaired "${device.name}". Links it held no longer work.`, {
		dim: false,
	});
}

/** @returns whether `verb` is one of the device commands. */
export async function runDeviceCommand(ctx: InteractiveModeContext, verb: string, rest: string): Promise<boolean> {
	if (verb !== "pair" && verb !== "devices" && verb !== "unpair") return false;
	const { devices } = ctx.collabController;
	try {
		if (verb === "pair") await pair(ctx, rest);
		else {
			await devices.start();
			await devices.refresh();
			if (verb === "unpair") await unpair(ctx, rest);
			else if (devices.list.length === 0) ctx.showStatus("No paired devices. Pair one with /collab pair.");
			else ctx.showStatus(`Paired devices\n${deviceList(devices.list)}`, { dim: false });
		}
	} catch (error) {
		ctx.showError(`/collab ${verb} failed: ${errorMessage(error)}`);
	}
	return true;
}

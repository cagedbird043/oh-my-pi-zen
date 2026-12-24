/**
 * Routes what the interactive host tells its terminal while it runs a guest's command to that guest as well.
 * Attribution follows the async call chain, so concurrent commands and unrelated host notices never mix.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type HostFeedbackLevel = "info" | "warning" | "error";
export type HostFeedbackSink = (level: HostFeedbackLevel, message: string) => void;

const activeSink = new AsyncLocalStorage<HostFeedbackSink>();

/** Runs `action` with every host notice it raises also handed to `sink`. */
export function withHostFeedback<T>(sink: HostFeedbackSink, action: () => T): T {
	return activeSink.run(sink, action);
}

/** Called by the interactive host's notice methods; does nothing outside a guest command. */
export function reportHostFeedback(level: HostFeedbackLevel, message: string): void {
	activeSink.getStore()?.(level, message);
}

/** Whether a guest's command is running here: dialogs it opens must reach the guest, not only this terminal. */
export function inGuestCommand(): boolean {
	return activeSink.getStore() !== undefined;
}

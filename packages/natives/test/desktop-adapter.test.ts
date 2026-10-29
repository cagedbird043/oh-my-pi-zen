import { afterEach, describe, expect, it, vi } from "bun:test";
import { adaptDesktopSession } from "../native/desktop-adapter.js";
import { desktopEscapeStops, forgetDesktopEscapeStops, startSessionBusBridge } from "../native/desktop.js";
import * as loaderState from "../native/loader-state.js";

/** A native session class shape whose prototype has exactly `methods`. */
const abi = (...methods: string[]) => ({ prototype: Object.fromEntries(methods.map(name => [name, () => {}])) });

describe("desktop native ABI requirements", () => {
	// Importing the shared native module must stay safe for non-desktop tools, so rejection waits for use.
	it.each([
		["missing desktop export", undefined, /^Unsupported:/],
		["legacy execute ABI", abi("execute"), /^Unsupported:/],
		["pre-zoom ABI", abi("click", "cancel"), /^Unsupported:/],
		["uncancellable ABI", abi("click", "captureRegion"), /^Unsupported:/],
		["pre-display-hold ABI", abi(), /holdDisplayUntilReleased, releaseDisplayAwake/],
	])("defers rejection of a %s until desktop use", (_label, NativeSession, message) => {
		const DesktopSession = adaptDesktopSession(NativeSession);
		expect(() => new DesktopSession({ display: "active" })).toThrow(message);
	});

	it("keeps base desktop reads available but refuses a partial scoped-control upgrade", () => {
		const base = abi(
			"click",
			"capture",
			"captureRegion",
			"cancel",
			"retire",
			"setRunDeadline",
			"observe",
			"listApplications",
			"openApplication",
			"menuItems",
			"menuSelect",
			"holdKeys",
			"holdMouse",
			"acquireControl",
			"releaseControl",
			"controlState",
			"bringToCurrentSpace",
			"axSelectText",
			"axFind",
			"holdDisplayUntilReleased",
			"releaseDisplayAwake",
			"escapeStops",
		);
		expect<unknown>(adaptDesktopSession(base)).toBe(base);
		for (const upgradedMethod of ["captureScoped", "canvasBasis"]) {
			const partial = { prototype: { ...base.prototype, [upgradedMethod]() {} } };
			const Session = adaptDesktopSession(partial);
			expect(() => new Session({})).toThrow(/missing featureCapabilities/);
		}
	});

	it("rejects an addon built before the Escape stop count", () => {
		// Every method present, so only the getter decides; without it the worker reads each run as stopped.
		const prototype = (escapeStops: boolean) =>
			new Proxy({}, { get: () => () => {}, has: (_target, key) => escapeStops || key !== "escapeStops" });
		const Current = { prototype: prototype(true) };
		expect<unknown>(adaptDesktopSession(Current)).toBe(Current);
		const Stale = adaptDesktopSession({ prototype: prototype(false) });
		expect(() => new Stale({ display: "active" })).toThrow(/^Unsupported: .*\(missing escapeStops\)/);
	});

	it("names the loaded addon file, its release and the rebuild when the addon predates the host", () => {
		const addon = {
			path: "/w/packages/natives/native/pi_natives.darwin-arm64.node",
			version: "18.8.7",
			packageVersion: "18.12.1",
			stale: true,
		};
		const Session = adaptDesktopSession(abi("click", "capture"), addon);
		let message = "";
		try {
			new Session({});
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toStartWith(
			"Unsupported: the desktop native addon is older than this host (missing captureRegion,",
		);
		expect(message).toContain(`Loaded ${addon.path} (@oh-my-pi/pi-natives@18.8.7; this host is @18.12.1)`);
		expect(message).toContain("bun run build:native");
		expect(message).not.toContain("click,");
		const Missing = adaptDesktopSession(undefined, { ...addon, version: null });
		expect(() => new Missing({})).toThrow("(missing DesktopSession). Loaded");
		expect(() => new Missing({})).toThrow("no release stamp");
	});

	it("guards KWin options without breaking official addons' host sessions", () => {
		class Official {
			constructor(readonly options?: unknown) {}
		}
		for (const method of [
			"click",
			"capture",
			"captureRegion",
			"cancel",
			"retire",
			"setRunDeadline",
			"observe",
			"listApplications",
			"openApplication",
			"menuItems",
			"menuSelect",
			"holdKeys",
			"holdMouse",
			"acquireControl",
			"releaseControl",
			"controlState",
			"bringToCurrentSpace",
			"axSelectText",
			"axFind",
			"holdDisplayUntilReleased",
			"releaseDisplayAwake",
		]) {
			Object.defineProperty(Official.prototype, method, { value: () => {} });
		}
		Object.defineProperty(Official.prototype, "escapeStops", { get: () => 0 });
		const Session = adaptDesktopSession(Official);
		expect(new Session({ display: "active" })).toBeInstanceOf(Official);
		expect(() => new Session({ kwinBusAddress: "unix:path=/tmp/agent-bus" })).toThrow(/KWin session options/);
		expect(() => new Session({ waylandDisplay: "agent-wayland" })).toThrow(/KWin session options/);
		Object.defineProperty(Official, "kwinSessionOptionsVersion", { value: () => 0, configurable: true });
		expect(() => new Session({ kwinBusAddress: "unix:path=/tmp/agent-bus" })).toThrow(/KWin session options/);
		expect(() => new Session({ waylandDisplay: "agent-wayland" })).toThrow(/KWin session options/);
		expect(new Session({ display: "active" })).toBeInstanceOf(Official);
		Object.defineProperty(Official, "kwinSessionOptionsVersion", { value: () => 1 });
		expect(new Session({ kwinBusAddress: "unix:path=/tmp/agent-bus" })).toBeInstanceOf(Official);
	});
});

describe("lazy desktop exports", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("report a stale addon's missing Escape exports with the stale-addon stub", () => {
		const missingNativeExport = loaderState.missingNativeExport;
		const stale = {
			path: "/w/packages/natives/native/pi_natives.darwin-arm64.node",
			version: "18.8.7",
			packageVersion: "18.12.1",
			stale: true,
		};
		vi.spyOn(loaderState, "loadNative").mockReturnValue({});
		vi.spyOn(loaderState, "missingNativeExport").mockImplementation(name => missingNativeExport(name, stale));
		for (const [name, call] of [
			["desktopEscapeStops", () => desktopEscapeStops("k")],
			["forgetDesktopEscapeStops", () => forgetDesktopEscapeStops("k")],
		] as const) {
			expect(call).toThrow(`\`${name}\` is missing`);
			expect(call).toThrow("bun run build:native");
		}
	});
	it("skips the session bridge on official addons and surfaces native startup failures", () => {
		vi.spyOn(loaderState, "loadNative").mockReturnValue({});
		expect(startSessionBusBridge("unix:path=/missing", ["org.freedesktop.secrets"])).toBeUndefined();
		vi.spyOn(loaderState, "loadNative").mockReturnValue({
			startSessionBusBridge() {
				throw new Error("host bus unavailable");
			},
		});
		expect(() => startSessionBusBridge("unix:path=/missing", ["org.freedesktop.secrets"])).toThrow(
			"host bus unavailable",
		);
	});
});

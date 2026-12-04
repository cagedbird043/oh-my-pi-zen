import { afterEach, beforeEach, describe, expect, it, spyOn, vi } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { cfgAdvisorEnabled } from "@oh-my-pi/pi-coding-agent/advisor/settings";
import { closeModelCache } from "@oh-my-pi/pi-catalog/model-cache";
import { resetSettingsForTest, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { CfgProtocolHandler, setCfgApprovalHost } from "@oh-my-pi/pi-coding-agent/internal-urls/cfg-protocol";
import { parseInternalUrl } from "@oh-my-pi/pi-coding-agent/internal-urls/parse";
import { type MCPAuthHandler, MCPManager } from "@oh-my-pi/pi-coding-agent/mcp/manager";
import { ExtensionUiController } from "@oh-my-pi/pi-coding-agent/modes/controllers/extension-ui-controller";
import { MCPCommandController } from "@oh-my-pi/pi-coding-agent/modes/controllers/mcp-command-controller";
import { InteractiveMode } from "@oh-my-pi/pi-coding-agent/modes/interactive-mode";
import { resolveAutoQaConsent, setAutoQaConsentHandler } from "@oh-my-pi/pi-coding-agent/tools/report-tool-issue";
import { AgentStorage } from "@oh-my-pi/pi-coding-agent/session/agent-storage";
import { HistoryStorage } from "@oh-my-pi/pi-coding-agent/session/history-storage";
import { closeSessionIndex } from "@oh-my-pi/pi-coding-agent/session/session-index";
import { disableStartupChrome, toolSession } from "./helpers/Ucodingagen27";
import { initTheme } from "../src/ui/theme/service";
import { getProjectDir, setProjectDir, Snowflake } from "@oh-my-pi/pi-utils";
import * as utils from "@oh-my-pi/pi-utils";
import { createModeTerminal } from "./helpers/mode-terminal";
import { createTestSession, type TestSessionContext } from "./utilities";

describe("cfg:// approval prompt wiring", () => {
	let tmp: string;
	let originalProject: string;
	let testSession: TestSessionContext | undefined;
	let mode: InteractiveMode | undefined;

	beforeEach(async () => {
		tmp = path.join(os.tmpdir(), `omp-cfg-timeout-${Snowflake.next()}`);
		await fs.mkdir(tmp, { recursive: true });
		originalProject = getProjectDir();
		setProjectDir(tmp);
		spyOn(utils, "getConfigRootDir").mockReturnValue(tmp);
		resetSettingsForTest();
		await initTheme();
		await Settings.init({ inMemory: true, cwd: tmp });
	});

	afterEach(async () => {
		setCfgApprovalHost(null);
		mode?.stop();
		mode = undefined;
		if (testSession) {
			await testSession.cleanup();
			testSession = undefined;
		}
		vi.restoreAllMocks();
		resetSettingsForTest();
		setProjectDir(originalProject);
		AgentStorage.close();
		HistoryStorage.close();
		closeSessionIndex();
		closeModelCache();
		await fs.rm(tmp, { recursive: true, force: true });
	});

	async function startMode(
		askTimeout: number | undefined,
		{ mcpManager, selector }: { mcpManager?: MCPManager; selector?: "pending" | "timeout" } = {},
	): Promise<Array<number | undefined>> {
		testSession = await createTestSession(
			askTimeout === undefined ? {} : { settingsOverrides: { "ask.timeout": askTimeout } },
		);
		disableStartupChrome(testSession.session.settings);
		mode = new InteractiveMode(
			testSession.session,
			"test",
			undefined,
			undefined,
			mcpManager,
			undefined,
			createModeTerminal({ columns: 200, rows: 60 }).frame,
		);
		spyOn(mode, "showHookConfirm").mockResolvedValue(true);
		const seen: Array<number | undefined> = [];
		spyOn(ExtensionUiController.prototype, "showCollabAwareSelector").mockImplementation(
			async (_title, _options, dialogOptions) => {
				seen.push(dialogOptions?.timeout);
				// Mirror the real dialog: a pre-aborted signal settles dismissed
				// without presenting; otherwise wait for the abort like a user
				// dismissal that only arrives via stop().
				if (dialogOptions?.signal?.aborted) return undefined;
				if (selector === "pending") {
					const { promise, resolve } = Promise.withResolvers<undefined>();
					dialogOptions?.signal?.addEventListener("abort", () => resolve(undefined), { once: true });
					await promise;
					return undefined;
				}
				if (selector === "timeout" && dialogOptions?.timeout !== undefined) dialogOptions.onTimeout?.();
				return "Allow once";
			},
		);
		await mode.init({ suppressWelcomeIntro: true });
		seen.length = 0;
		return seen;
	}

	function outcomeOf(result: unknown): unknown {
		return (result as { details?: { cfg?: { outcome?: string } } }).details?.cfg?.outcome;
	}

	async function waitForPrompt(seen: Array<number | undefined>): Promise<void> {
		const start = Date.now();
		while (seen.length === 0) {
			if (Date.now() - start > 10_000) throw new Error("approval prompt never appeared");
			await Bun.sleep(25);
		}
	}

	function driveWrite(signal?: AbortSignal): Promise<unknown> {
		const session = toolSession(testSession!.tempDir, {
			hasUI: true,
			settingsApproval: true,
			taskDepth: 0,
			settings: testSession!.session.settings,
		});
		return new CfgProtocolHandler().write(parseInternalUrl("cfg://advisor/enabled"), "true", { session, signal });
	}

	// #15080: the actual dialog must use the configured deadline, not a fixed 10s.
	it.each([
		[undefined, 120_000],
		[0, undefined],
		[45, 45_000],
	] as const)(
		"uses ask.timeout=%s for the approval deadline",
		async (timeout, expected) => {
			const seen = await startMode(timeout);
			expect(outcomeOf(await driveWrite())).toBe("applied");
			expect(seen).toEqual([expected]);
		},
		60_000,
	);

	it("rejects a default-deadline approval even when the selector auto-picks Allow once", async () => {
		await startMode(undefined, { selector: "timeout" });
		const { session } = testSession!;
		const waits = spyOn(session, "waitForUser");

		await expect(driveWrite()).rejects.toThrow(/did not answer the approval prompt.*in time/);
		expect(cfgAdvisorEnabled.get(session.settings)).toBe(false);
		expect(waits).not.toHaveBeenCalled();
	}, 60_000);

	it.each(["mode stops", "turn aborts"] as const)(
		"declines pending approval when %s",
		async reason => {
			const seen = await startMode(0, { selector: "pending" });
			const turn = new AbortController();
			const first = driveWrite(turn.signal);
			// On shutdown both the current prompt and the write behind the mutex must settle.
			const second = reason === "mode stops" ? driveWrite() : undefined;
			await waitForPrompt(seen);
			if (reason === "mode stops") mode!.stop();
			else turn.abort();
			expect(outcomeOf(await first)).toBe("declined");
			if (second) expect(outcomeOf(await second)).toBe("declined");
			expect(seen).toEqual([undefined]);
		},
		60_000,
	);

	it("runs untimed cfg://, auto-QA and MCP sign-in prompts as waits for the user", async () => {
		const manager = new MCPManager(tmp, async () => ({ configs: {}, sources: {}, exaApiKeys: [] }));
		const setAuthHandler = spyOn(manager, "setAuthHandler");
		await startMode(0, { mcpManager: manager });
		const authHandler: MCPAuthHandler | undefined = setAuthHandler.mock.calls[0]?.[0];
		const waits = spyOn(testSession!.session, "waitForUser");
		spyOn(MCPCommandController.prototype, "handleMCPAuthChallenge").mockResolvedValue(undefined);

		await driveWrite();
		expect(waits).toHaveBeenCalledTimes(1);
		await resolveAutoQaConsent(undefined, {
			tool: "read",
			report: "selector dropped a line",
			source: "builtin",
			model: "unknown",
			version: "0.0.0",
		});
		expect(waits).toHaveBeenCalledTimes(2);
		await authHandler!("server", { wwwAuthenticate: [] });
		expect(waits).toHaveBeenCalledTimes(3);
		setAutoQaConsentHandler(null);
	}, 60_000);
});

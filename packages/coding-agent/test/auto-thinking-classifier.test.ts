import { afterEach, describe, expect, it, vi } from "bun:test";
import { ThinkingLevel } from "@oh-my-pi/pi-agent-core";
import { Effort, type Model } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { classifyDifficulty } from "@oh-my-pi/pi-coding-agent/auto-thinking/classifier";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
	AUTO_THINKING,
	clampAutoThinkingEffort,
	clampThinkingLevelToCeiling,
	modelSupportsEffortCeiling,
	parseConfiguredThinkingLevel,
	parseEffort,
	parseThinkingLevel,
	resolveProvisionalAutoLevel,
	resolveTaskEffortLevel,
} from "@oh-my-pi/pi-coding-agent/thinking/levels";
import { createInMemoryAuthStorage } from "./helpers/agent-session-setup";
import { NATIVE_JUDGE, NATIVE_JUDGE_SELECTOR, nativeJudgeReply, stubNativeJudge } from "./helpers/native-judge";

const sonnet = getBundledModel("anthropic", "claude-sonnet-4-6")!;
const MAX_LADDER = [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh, Effort.Max];
const XHIGH_LADDER = [Effort.Low, Effort.Medium, Effort.High, Effort.XHigh];
const request = "cut over the storage layer";

function ladder(efforts: Effort[], defaultLevel?: Effort, effortMap?: Partial<Record<Effort, string>>): Model {
	const id = `mock-${efforts.join("-")}`;
	return buildModel({
		id,
		name: id,
		api: "openai-completions",
		provider: "mock",
		baseUrl: "https://example.com",
		reasoning: true,
		thinking: { mode: "effort", efforts, defaultLevel, ...(effortMap ? { effortMap } : {}) },
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 4096,
	});
}

/** Devin models report reasoning but expose no `thinking.efforts` (issue #3356). */
const devinModel = {
	id: "glm-5-2",
	name: "GLM-5.2",
	api: "devin-agent",
	provider: "devin",
	baseUrl: "https://server.codeium.com",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 4096,
} as Model;

function createRegistry(models: Model[], keys: Record<string, string> = {}): ModelRegistry {
	const authStorage = createInMemoryAuthStorage();
	for (const provider in keys) authStorage.keys.setRuntime(provider, keys[provider]!);
	const registry = new ModelRegistry(authStorage, "/nonexistent/auto-thinking-models.yml");
	vi.spyOn(registry, "getAvailable").mockReturnValue(models);
	return registry;
}

function nativeFixture(targetModel: Model, answer: string, maxEffort: "xhigh" | "max" = "xhigh") {
	const settings = Settings.isolated({
		modelRoles: { judge: NATIVE_JUDGE_SELECTOR },
		"providers.autoThinkingMaxEffort": maxEffort,
	});
	const registry = createRegistry([NATIVE_JUDGE], { [NATIVE_JUDGE.provider]: "test-key" });
	const { requests } = stubNativeJudge(() =>
		nativeJudgeReply({
			level: { type: "choice", choice: answer, confidence: 0.8, probabilities: { [answer]: 0.8 } },
		}),
	);
	return { deps: { settings, registry, model: targetModel }, requests };
}

describe("auto thinking classifier helpers", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("parses thinking selectors without widening provider-facing ones", () => {
		expect(parseConfiguredThinkingLevel(AUTO_THINKING)).toBe(AUTO_THINKING);
		expect(parseConfiguredThinkingLevel(Effort.High)).toBe(Effort.High);
		expect(parseConfiguredThinkingLevel("bogus")).toBeUndefined();
		expect(parseThinkingLevel(AUTO_THINKING)).toBeUndefined();
		expect(parseThinkingLevel(ThinkingLevel.Off)).toBe(ThinkingLevel.Off);
		expect(parseEffort("max")).toBe(Effort.Max);
		expect(parseThinkingLevel("max")).toBe(ThinkingLevel.Max);
		expect(parseConfiguredThinkingLevel("max")).toBe(ThinkingLevel.Max);
		for (const selector of ["toString", "constructor", "__proto__"]) {
			expect(parseEffort(selector)).toBeUndefined();
			expect(parseThinkingLevel(selector)).toBeUndefined();
			expect(parseConfiguredThinkingLevel(selector)).toBeUndefined();
		}
	});

	it("classifies a delegated turn from its solution space alone, falling back to the request when blank", async () => {
		const fixture = nativeFixture(ladder(XHIGH_LADDER), "xhigh");
		await classifyDifficulty(
			{ request: "update the retry handler", solutionSpace: " deadlock cause open, no repro " },
			fixture.deps,
		);
		await classifyDifficulty({ request: "update the retry handler", solutionSpace: "   " }, fixture.deps);
		expect(fixture.requests.map(request => request.state)).toEqual([
			{ solution_space: "deadlock cause open, no repro" },
			{ request: "update the retry handler" },
		]);
	});

	it.each([
		["an off-ladder tier", [Effort.Medium, Effort.High], "low", "xhigh"],
		// A `max` the question never offered fails classification rather than crossing the default ceiling.
		["max without opt-in", MAX_LADDER, "max", "xhigh"],
	] as const)("rejects judge answers naming %s", async (_name, efforts, answer, maxEffort) => {
		const fixture = nativeFixture(ladder([...efforts]), answer, maxEffort);
		await expect(classifyDifficulty({ request }, fixture.deps)).rejects.toThrow();
	});

	it.each([
		["opted-in max", MAX_LADDER, "max", Effort.Max],
		["max-only ladder when opted in", [Effort.Max], "max", Effort.Max],
	] as const)("resolves %s", async (_name, efforts, answer, expected) => {
		const fixture = nativeFixture(ladder([...efforts]), answer, "max");
		expect(await classifyDifficulty({ request }, fixture.deps)).toBe(expected);
	});

	it("keeps the judge prompt free of tiers the sparse ladder does not offer", async () => {
		// Without `xhigh` on the ladder, `max` must still be decidable from its own rubric.
		const fixture = nativeFixture(ladder([Effort.Low, Effort.High, Effort.Max]), "max", "max");
		expect(await classifyDifficulty({ request }, fixture.deps)).toBe(Effort.Max);
		expect(JSON.stringify(fixture.requests[0]?.questions)).not.toContain("xhigh");
	});

	it.each([
		// `["max"]` has nothing at or below the default ceiling; the session keeps its current level.
		["no level on a max-only ladder", [Effort.Max], undefined],
		["the only tier under the ceiling", [Effort.High, Effort.Max], Effort.High],
		// The question never offers `minimal`, yet auto must land on the model's only tier.
		["a below-low ladder to its own tier", [Effort.Minimal], Effort.Minimal],
	] as const)("resolves %s without consulting a judge", async (_name, efforts, expected) => {
		const fixture = nativeFixture(ladder([...efforts]), "low");
		const keyless = { ...fixture.deps, registry: createRegistry([]) };
		expect(await classifyDifficulty({ request }, keyless)).toBe(expected);
		expect(fixture.requests).toEqual([]);
	});

	it("resolves provisional levels and clamps auto effort to model support, never below low", () => {
		expect(resolveProvisionalAutoLevel(ladder([Effort.Max]))).toBeUndefined();
		expect(resolveProvisionalAutoLevel(ladder(MAX_LADDER, Effort.Max))).toBe(Effort.XHigh);
		expect(clampAutoThinkingEffort(sonnet, Effort.XHigh)).toBe(Effort.High);
		expect(clampAutoThinkingEffort(sonnet, Effort.Minimal)).toBe(Effort.Low);
		expect(clampAutoThinkingEffort(ladder(XHIGH_LADDER), Effort.Max)).toBe(Effort.XHigh);
		// `auto` must not invent an effort for devin, or `requireSupportedEffort` throws in stream.ts.
		for (const effort of [Effort.Low, Effort.XHigh, Effort.Max]) {
			expect(clampAutoThinkingEffort(devinModel, effort)).toBeUndefined();
		}
		expect(resolveProvisionalAutoLevel(devinModel)).toBeUndefined();
	});

	it("maps effort ceilings through model aliases before stepping down", () => {
		const aliased = ladder([Effort.Low, Effort.High, Effort.Max], undefined, {
			[Effort.Medium]: Effort.High,
			[Effort.XHigh]: Effort.Max,
		});
		// On a low/high/max host, a medium or xhigh cap takes the model's alias tier, not low.
		expect(clampThinkingLevelToCeiling(aliased, Effort.Max, Effort.Medium)).toBe(Effort.High);
		expect(clampThinkingLevelToCeiling(aliased, Effort.Max, Effort.XHigh)).toBe(Effort.Max);
		expect(resolveTaskEffortLevel(aliased, "hi", Effort.Medium)).toBe(Effort.High);
		expect(modelSupportsEffortCeiling(aliased, Effort.Medium)).toBe(true);

		const highOnlyAliased = ladder([Effort.High], undefined, { [Effort.Medium]: Effort.High });
		expect(modelSupportsEffortCeiling(highOnlyAliased, Effort.Medium)).toBe(true);
		expect(modelSupportsEffortCeiling(ladder([Effort.High]), Effort.Medium)).toBe(false);
	});

	it("keeps persistent out of automatic and capped task efforts, even above max on the selector", () => {
		const astra = getBundledModel("openai-codex", "gpt-6.3-astra")!;
		expect(resolveTaskEffortLevel(astra, "hi")).toBe(Effort.Max);
		expect(clampAutoThinkingEffort(astra, Effort.Max)).toBe(Effort.Max);
		expect(clampThinkingLevelToCeiling(astra, Effort.Persistent, Effort.Max)).toBe(Effort.Max);
		expect(clampThinkingLevelToCeiling(astra, Effort.Persistent, Effort.High)).toBe(Effort.High);
	});

	it("maps task effort selectors onto each model's supported thinking range", () => {
		// hi = model ceiling; lo = floor; med = lower-middle of the supported range.
		const xhigh = ladder(XHIGH_LADDER);
		expect(resolveTaskEffortLevel(xhigh, "hi")).toBe(Effort.XHigh);
		expect(resolveTaskEffortLevel(xhigh, "lo")).toBe(Effort.Low);
		expect(resolveTaskEffortLevel(xhigh, "med")).toBe(Effort.Medium);
		const sonnetEfforts = sonnet.thinking?.efforts ?? [];
		expect(resolveTaskEffortLevel(sonnet, "hi")).toBe(sonnetEfforts.at(-1));
		expect(resolveTaskEffortLevel(sonnet, "lo")).toBe(sonnetEfforts[0]);
		expect(() => resolveTaskEffortLevel(ladder([Effort.High]), "hi", Effort.Low)).toThrow(
			"mock/mock-high has no supported thinking effort at or below task.maxEffort=low",
		);
		// No controllable effort surface → undefined, so the spawn keeps its default selector.
		expect(resolveTaskEffortLevel(devinModel, "hi")).toBeUndefined();
		// No model at all → full canonical range.
		expect(resolveTaskEffortLevel(undefined, "lo")).toBe(Effort.Minimal);
		expect(resolveTaskEffortLevel(undefined, "hi")).toBe(Effort.Max);
	});
});

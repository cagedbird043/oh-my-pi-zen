import { afterEach, describe, expect, it, vi } from "bun:test";
import type { Api, AssistantMessage, Model } from "@oh-my-pi/pi-ai";
import * as ai from "@oh-my-pi/pi-ai";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import {
	classifyUnexpectedStop,
	isUnexpectedStopCandidate,
} from "@oh-my-pi/pi-coding-agent/session/unexpected-stop-classifier";
import { createInMemoryAuthStorage } from "./helpers/agent-session-setup";
import { asGlobalFetch } from "./helpers/fetch-mock";

afterEach(() => {
	vi.restoreAllMocks();
});

function makeRegistry(models: Model<Api>[], keys: Record<string, string> = {}): ModelRegistry {
	const authStorage = createInMemoryAuthStorage();
	for (const provider in keys) authStorage.keys.setRuntime(provider, keys[provider]!);
	const registry = new ModelRegistry(authStorage, "/nonexistent/unexpected-stop-models.yml");
	vi.spyOn(registry, "getAvailable").mockReturnValue(models);
	return registry;
}

describe("isUnexpectedStopCandidate", () => {
	const text = { type: "text", text: "I should continue." } as const;
	const thinking = { type: "thinking", thinking: "Plan the next step" } as const;
	const cases: [string, AssistantMessage["stopReason"], AssistantMessage["content"], boolean][] = [
		["text", "stop", [text], true],
		["length stop", "length", [text], false],
		["tool call", "stop", [text, { type: "toolCall", id: "call-1", name: "bash", arguments: {} }], false],
		["whitespace", "stop", [{ ...text, text: "  \n\t " }], false],
		["empty output", "stop", [], false],
		["signed thinking", "stop", [{ ...thinking, thinkingSignature: "reasoning_content" }], true],
		["unsigned thinking", "stop", [thinking], false],
		// A signed empty reasoning item must not cause an already-delivered image to be regenerated.
		[
			"signed thinking and image",
			"stop",
			[
				{ ...thinking, thinking: "", thinkingSignature: "rs_123" },
				{ type: "image", data: "aGVsbG8=", mimeType: "image/png" },
			],
			false,
		],
	];
	it.each(cases)("classifies %s", (_name, stopReason, content, expected) => {
		expect(isUnexpectedStopCandidate({ stopReason, content } as AssistantMessage)).toBe(expected);
	});
});

describe("classifyUnexpectedStop", () => {
	it("uses the selected TypeSafe judge and thresholds the yes-probability", async () => {
		const jev = {
			id: "jev-preview",
			name: "JEV Preview",
			api: "typesafe",
			provider: "typesafe",
			baseUrl: "https://judge.example.test/",
			kind: "judge",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128_000,
			maxTokens: 4096,
		} as Model<Api>;
		const settings = Settings.isolated({ modelRoles: { judge: "typesafe/jev-preview" } });
		const registry = makeRegistry([jev], { typesafe: "ts-key" });
		const completeSimpleMock = vi.spyOn(ai, "completeSimple");
		const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(
			asGlobalFetch(async (url, init) => {
				expect(String(url)).toBe("https://judge.example.test/v1/systemone");
				const body = JSON.parse(String(init?.body)) as {
					model: string;
					questions: Record<string, { type: string }>;
				};
				expect(body.model).toBe("jev-preview");
				expect(body.questions.stopped.type).toBe("noul");
				expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ts-key");
				return Response.json({
					model: "jev-latest",
					answers: { stopped: { type: "noul", noul: 0.31 } },
					usage: { input_tokens: 10, output_tokens: 1 },
				});
			}),
		);

		const result = await classifyUnexpectedStop(
			{ message: "Let me run the tests next." },
			{
				settings,
				registry,
				sessionId: "session-1",
			},
		);

		expect(result).toBe(false);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(completeSimpleMock).not.toHaveBeenCalled();
	});

	it("returns undefined instead of throwing when every judge fails", async () => {
		const settings = Settings.isolated({ modelRoles: { judge: "missing/judge" } });
		const registry = makeRegistry([]);

		expect(
			await classifyUnexpectedStop({ message: "Doing that now." }, { settings, registry, sessionId: "s" }),
		).toBeUndefined();
	});
});

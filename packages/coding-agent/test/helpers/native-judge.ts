import { vi } from "bun:test";
import type { JudgmentState, Model, Questions } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { asGlobalFetch } from "./fetch-mock";

export const NATIVE_JUDGE: Model = buildModel({
	id: "test-judge",
	name: "Test Judge",
	api: "openrouter-decisions",
	provider: "openrouter",
	baseUrl: "https://native-judge.example.test",
	kind: "judge",
	reasoning: false,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 32_000,
	maxTokens: 1024,
});

export const NATIVE_JUDGE_SELECTOR = `${NATIVE_JUDGE.provider}/${NATIVE_JUDGE.id}`;

interface NativeJudgeBody {
	model: string;
	state: JudgmentState;
	questions: Questions;
}

/** Stub the native transport, leaving role resolution, request encoding, and answer decoding intact. */
export function stubNativeJudge(respond: (request: NativeJudgeBody) => Response | Promise<Response>) {
	const requests: NativeJudgeBody[] = [];
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(
		asGlobalFetch(async (url, init) => {
			if (String(url) !== `${NATIVE_JUDGE.baseUrl}/decisions`) throw new Error(`unexpected fetch: ${url}`);
			const request = JSON.parse(String(init?.body)) as NativeJudgeBody;
			requests.push(request);
			return respond(request);
		}),
	);
	return { requests, fetch };
}

export function nativeJudgeReply(answers: Record<string, unknown>, cost = 0): Response {
	return Response.json({ model: NATIVE_JUDGE.id, answers, usage: { input_tokens: 11, output_tokens: 2, cost } });
}

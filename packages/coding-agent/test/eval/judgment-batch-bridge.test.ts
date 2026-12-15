import { afterAll, afterEach, describe, expect, it, vi } from "bun:test";
import * as path from "node:path";
import * as ai from "@oh-my-pi/pi-ai";
import { TempDir } from "@oh-my-pi/pi-utils";
import { $ } from "bun";
import { AsyncJobManager } from "../../src/async";
import { ModelRegistry } from "../../src/config/model-registry";
import { Settings } from "../../src/config/settings";
import { disposeAllVmContexts } from "../../src/eval/js/context-manager";
import { executeJs } from "../../src/eval/js/executor";
import {
	type JudgmentBatchItem,
	type JudgmentBatchStatus,
	releaseJudgmentBatches,
	runEvalJudgmentBatch,
} from "../../src/eval/judgment-batch-bridge";
import {
	isJudgmentBatchProgress,
	JUDGMENT_BATCH_PROGRESS_EVENT_CHANNEL,
	type JudgmentBatchProgress,
} from "../../src/eval/judgment-batch-events";
import type { PythonResult } from "../../src/eval/py/executor";
import type { ToolSession } from "../../src/tools";
import { EventBus } from "../../src/utils/event-bus";
import { createInMemoryAuthStorage } from "../helpers/agent-session-setup";
import { NATIVE_JUDGE, NATIVE_JUDGE_SELECTOR, nativeJudgeReply, stubNativeJudge } from "../helpers/native-judge";
import { IMAGE_ONE, IMAGE_TWO, makeModel, trapImageSources, withSaturatedEvalSlots } from "../helpers/tcodingagen23";

const SMOL = makeModel("p", "smol");
const QUESTIONS = { tests: { type: "bool", instructions: "Does the request mention tests?" } };
const YES = { tests: { type: "bool", bool: 0.71 } } as const;
const NO = { tests: { type: "bool", bool: 0.69 } } as const;
/** Billed amount per mocked judgment attempt; batches sum it into `status().cost`. */
const REPLY_COST = 0.001;

const managers = new Set<AsyncJobManager>();

function makeSession(
	opts: { agentId?: string; jobs?: boolean; vision?: boolean; cwd?: string; chatOnly?: boolean } = {},
) {
	const settings = Settings.isolated({
		"task.isolation.enabled": false,
		modelRoles: { judge: opts.chatOnly ? "p/smol" : NATIVE_JUDGE_SELECTOR },
	});
	const authStorage = createInMemoryAuthStorage();
	authStorage.keys.setRuntime("p", "test-key");
	authStorage.keys.setRuntime(NATIVE_JUDGE.provider, "judge-key");
	const modelRegistry = new ModelRegistry(authStorage, "/nonexistent/judgment-batch-models.yml");
	vi.spyOn(modelRegistry, "getAvailable").mockReturnValue(
		opts.chatOnly ? [SMOL] : [opts.vision ? { ...NATIVE_JUDGE, input: ["text", "image"] } : NATIVE_JUDGE],
	);
	const manager =
		opts.jobs === false ? undefined : new AsyncJobManager({ retentionMs: 60_000, onJobComplete: () => {} });
	if (manager) managers.add(manager);
	const session = {
		cwd: opts.cwd ?? process.cwd(),
		settings,
		modelRegistry,
		getSessionId: () => "sess-1",
		getAgentId: () => opts.agentId ?? "Main",
		asyncJobManager: manager,
	} as unknown as ToolSession;
	return { session, manager };
}

/** Route each mock native request by its state; gated states block until released. */
function mockJudge(answers: Record<string, number | Response | Promise<number>>) {
	return stubNativeJudge(async ({ state }) => {
		const text = Array.isArray(state) ? state[0] : state;
		const answer = typeof text === "string" ? await answers[text] : undefined;
		return answer instanceof Response
			? answer
			: nativeJudgeReply({ tests: { type: "noul", noul: answer ?? NO.tests.bool } }, REPLY_COST);
	});
}

const imageState = (state: string, image: typeof IMAGE_ONE) => [
	state,
	{ type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.data}` } },
];

async function createItems(session: ToolSession, items: unknown[], extra: Record<string, unknown> = {}) {
	return (await runEvalJudgmentBatch(
		{ op: "create", items, questions: QUESTIONS, ...extra },
		{ session },
	)) as JudgmentBatchStatus;
}

function create(session: ToolSession, states: unknown[], extra: Record<string, unknown> = {}) {
	return createItems(
		session,
		states.map((state, key) => ({ key, state })),
		extra,
	);
}

async function drain(session: ToolSession, id: string, timeoutMs?: number): Promise<JudgmentBatchItem[]> {
	const result = (await runEvalJudgmentBatch({ op: "drain", id, timeoutMs }, { session })) as {
		items: JudgmentBatchItem[];
	};
	return result.items;
}

async function status(session: ToolSession, id: string): Promise<JudgmentBatchStatus> {
	return (await runEvalJudgmentBatch({ op: "status", id }, { session })) as JudgmentBatchStatus;
}

afterEach(async () => {
	releaseJudgmentBatches("Main");
	releaseJudgmentBatches("Other");
	for (const manager of managers) await manager.dispose();
	managers.clear();
	vi.restoreAllMocks();
});

afterAll(async () => {
	await disposeAllVmContexts();
});

describe("judge_batch bridge", () => {
	it("settles a chat-only batch with configuration errors rather than probabilities", async () => {
		const { fetch } = mockJudge({});
		const chat = vi.spyOn(ai, "completeSimple");
		const { session } = makeSession({ chatOnly: true });
		const { id } = await create(session, ["one", "two"]);
		const items = await drain(session, id, 5_000);
		expect(items).toHaveLength(2);
		for (const item of items) {
			expect(item.answers).toBeUndefined();
			expect(item.error).toMatch(/p\/smol.*Configure the judge role/);
		}
		await expect(drain(session, id, 0)).rejects.toThrow(/only 0\/2 item\(s\) judged/);
		expect(chat).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("publishes live progress between cells without a job manager or drain calls", async () => {
		const gate = Promise.withResolvers<number>();
		mockJudge({ "state-fast": YES.tests.bool, "state-gated": gate.promise });
		const { session } = makeSession({ jobs: false });
		session.eventBus = new EventBus();
		const events: JudgmentBatchProgress[] = [];
		const intermediate = Promise.withResolvers<void>();
		const finished = Promise.withResolvers<void>();
		session.eventBus.on(JUDGMENT_BATCH_PROGRESS_EVENT_CHANNEL, event => {
			if (!isJudgmentBatchProgress(event)) return;
			events.push(event);
			if (event.running && event.done === 1) intermediate.resolve();
			if (!event.running) finished.resolve();
		});
		try {
			await create(session, ["state-fast", "state-gated"], { intent: "Classifying: Test idiomacy" });
			await intermediate.promise;
			expect(events[0]).toMatchObject({
				intent: "Classifying: Test idiomacy",
				done: 0,
				total: 2,
				cost: 0,
				running: true,
			});
			expect(events.at(-1)).toMatchObject({ done: 1, total: 2, running: true });
		} finally {
			gate.resolve(NO.tests.bool);
		}
		await finished.promise;
		expect(events.at(-1)).toMatchObject({ done: 2, total: 2, failed: 0, running: false });
		expect(events.at(-1)?.cost).toBeCloseTo(2 * REPLY_COST, 6);
	});

	it.each([
		{ args: { op: "create", items: [] }, error: "items must not be empty" },
		{
			args: {
				op: "create",
				items: [
					{ key: "a", state: "x" },
					{ key: "a", state: "y" },
				],
			},
			error: 'duplicate item key "a"',
		},
		{ args: { op: "create", items: [{ key: "a", state: "" }] }, error: "state must not be empty" },
		{
			args: { op: "create", items: [{ key: "a", state: "x" }], concurrency: -1 },
			error: "concurrency must be a non-negative integer",
		},
		{ args: { op: "drain", id: "jdgb-missing" }, error: 'unknown judge_batch "jdgb-missing"' },
		{
			args: { op: "create", items: [{ key: "a", state: "x" }], images: { unknown: [IMAGE_ONE] } },
			error: "images must be provided on each item",
		},
	])("validates before starting: $error", async ({ args, error }) => {
		const { fetch } = mockJudge({});
		await expect(
			runEvalJudgmentBatch({ questions: QUESTIONS, ...args }, { session: makeSession().session }),
		).rejects.toThrow(error);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("routes per-item images and keeps malformed images as per-item failures", async () => {
		using tempDir = TempDir.createSync("omp-eval-judge-batch-bad-image-");
		const brokenPath = tempDir.join("broken.png");
		await Bun.write(brokenPath, "not an image");
		const { requests, fetch } = mockJudge({ "state-zero": YES.tests.bool, "state-one": YES.tests.bool });
		const { session } = makeSession({ vision: true, jobs: false });
		const created = await createItems(
			session,
			[
				{ key: 0, state: "state-zero", images: [IMAGE_ONE] },
				{ key: 1, state: "state-one", images: [IMAGE_TWO] },
				{ key: "broken", state: "state-broken", images: [brokenPath] },
			],
			{ concurrency: 3, retries: 0 },
		);

		const items = await drain(session, created.id, 5_000);
		expect(items.find(item => item.key === 0)?.answers).toEqual(YES);
		expect(items.find(item => item.key === 1)?.answers).toEqual(YES);
		expect(items.find(item => item.key === "broken")?.error).toContain("invalid judgment image source");
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(requests.map(request => request.state)).toContainEqual(imageState("state-zero", IMAGE_ONE));
		expect(requests.map(request => request.state)).toContainEqual(imageState("state-one", IMAGE_TWO));
	});

	it("waits for shared admission before loading images and releases after loader failure", async () => {
		const { session } = makeSession({ jobs: false });
		await withSaturatedEvalSlots(async releaseOne => {
			let loaderStarted = false;
			const created = await createItems(
				session,
				[{ key: "broken", state: "state-broken", images: trapImageSources(() => (loaderStarted = true)) }],
				{ concurrency: 1, retries: 0 },
			);
			expect(await status(session, created.id)).toMatchObject({ done: 0, running: true });
			expect(await drain(session, created.id, 0)).toEqual([]);
			expect(loaderStarted).toBe(false);

			releaseOne();
			const [item] = await drain(session, created.id, 5_000);
			expect(loaderStarted).toBe(true);
			expect(item?.error).toContain("images[0] path must not be empty");
		});
	});

	it("cancels a batch item waiting for shared admission before image loading", async () => {
		const { session } = makeSession({ jobs: false });
		await withSaturatedEvalSlots(async releaseOne => {
			let loaderStarted = false;
			const created = await createItems(
				session,
				[{ key: "cancelled", state: "state-cancelled", images: trapImageSources(() => (loaderStarted = true)) }],
				{ concurrency: 1, retries: 0 },
			);
			expect(await runEvalJudgmentBatch({ op: "cancel", id: created.id }, { session })).toEqual({ cancelled: true });
			expect(await drain(session, created.id, 5_000)).toEqual([{ key: "cancelled", error: "cancelled" }]);
			expect(loaderStarted).toBe(false);
			releaseOne();
		});
	});

	it("drains settled items through a cursor, records failures per item, and settles the job", async () => {
		const gate = Promise.withResolvers<number>();
		mockJudge({
			"state-a": YES.tests.bool,
			"state-b": new Response("could not decide", { status: 400 }),
			"state-c": gate.promise,
		});
		const { session, manager } = makeSession();
		const created = await create(session, ["state-a", "state-b", "state-c"], { retries: 0 });
		expect(created).toMatchObject({ total: 3, running: true });

		const first = await drain(session, created.id, 5_000);
		if (first.length === 1) first.push(...(await drain(session, created.id, 5_000)));
		expect(first.map(item => item.key).sort()).toEqual([0, 1]);
		expect(first.find(item => item.key === 0)).toEqual({ key: 0, answers: YES, model: NATIVE_JUDGE_SELECTOR });
		expect(first.find(item => item.key === 1)?.error).toContain("400");
		// Nothing new and the run is still going: a zero timeout returns immediately with nothing.
		expect(await drain(session, created.id, 0)).toEqual([]);

		const pending = drain(session, created.id, 5_000);
		gate.resolve(NO.tests.bool);
		expect(await pending).toEqual([{ key: 2, answers: NO, model: NATIVE_JUDGE_SELECTOR }]);
		expect(await drain(session, created.id, 0)).toEqual([]);

		const final = await status(session, created.id);
		expect(final).toMatchObject({ done: 3, failed: 1, running: false, model: NATIVE_JUDGE_SELECTOR });
		expect(final.error).toBeUndefined();
		expect(await runEvalJudgmentBatch({ op: "results", id: created.id }, { session })).toEqual({
			results: { "0": YES, "2": NO },
		});
		const failed = (await runEvalJudgmentBatch({ op: "failed", id: created.id }, { session })) as {
			failed: Record<string, string>;
		};
		expect(Object.keys(failed.failed)).toEqual(["1"]);

		const job = manager?.getJob(created.id);
		expect(job?.status).toBe("completed");
		expect(job?.resultText).toContain(`judged 3/3 · 1 failed · $0.0020 · ${NATIVE_JUDGE_SELECTOR}`);
	});

	it("retries an image-backed item once and preserves its prepared image for the answer", async () => {
		let attempt = 0;
		const { requests } = stubNativeJudge(() =>
			attempt++ === 0
				? new Response("failed", { status: 400 })
				: nativeJudgeReply({ tests: { type: "noul", noul: YES.tests.bool } }),
		);
		const { session } = makeSession({ vision: true });
		const created = await createItems(session, [{ key: "retry", state: "state-a", images: [IMAGE_ONE] }]);

		const [item] = await drain(session, created.id, 5_000);
		expect(item?.answers).toEqual(YES);
		expect(requests.map(request => request.state)).toEqual(Array(2).fill(imageState("state-a", IMAGE_ONE)));
	});

	it("raises from drain only after the cursor is exhausted when min_ok is unmet", async () => {
		mockJudge({ "state-a": new Response("could not decide", { status: 400 }) });
		const { session, manager } = makeSession();
		const created = await create(session, ["state-a"], { retries: 0, minOk: 1 });
		const items = await drain(session, created.id, 5_000);
		expect(items).toHaveLength(1);
		expect(items[0]?.error).toContain("400");
		await expect(drain(session, created.id, 0)).rejects.toThrow("only 0/1 item(s) judged (min_ok=1)");
		expect(manager?.getJob(created.id)?.status).toBe("failed");
	});

	it("cancels in-flight and unstarted items and cancels the job", async () => {
		const gate = Promise.withResolvers<number>();
		mockJudge({ "state-a": gate.promise, "state-b": gate.promise });
		const { session, manager } = makeSession();
		const created = await create(session, ["state-a", "state-b"], { concurrency: 1 });
		const cancel = () => runEvalJudgmentBatch({ op: "cancel", id: created.id }, { session });
		expect(await drain(session, created.id, 0)).toEqual([]);

		expect(await cancel()).toEqual({ cancelled: true });
		gate.resolve(YES.tests.bool);
		expect((await drain(session, created.id, 5_000)).map(item => item.error)).toEqual(["cancelled", "cancelled"]);
		expect((await status(session, created.id)).running).toBe(false);
		expect(await cancel()).toEqual({ cancelled: false });
		expect(manager?.getJob(created.id)?.status).toBe("cancelled");
	});

	it("scopes attach and release to the owning agent", async () => {
		mockJudge({ "state-a": YES.tests.bool });
		const { session } = makeSession();
		const created = await create(session, ["state-a"]);
		const attach = (owner: ToolSession) => runEvalJudgmentBatch({ op: "attach", id: created.id }, { session: owner });
		const unknown = `unknown judge_batch "${created.id}"`;

		expect(await attach(session)).toMatchObject({ id: created.id, total: 1 });
		await expect(attach(makeSession({ agentId: "Other" }).session)).rejects.toThrow(unknown);
		releaseJudgmentBatches("Main");
		await expect(attach(session)).rejects.toThrow(unknown);
	});
});

describe("judgeBatch() JS runtime", () => {
	it("routes mapped images and settles malformed attachments per item through the actual bridge", async () => {
		const tempDir = TempDir.createSync("omp-eval-judge-batch-js-");
		try {
			const { requests, fetch } = mockJudge({ "state-zero": YES.tests.bool });
			const { session } = makeSession({ vision: true, jobs: false, cwd: tempDir.path() });
			const cell = [
				'const questions = { tests: { type: "bool", instructions: "Does the request mention tests?" } };',
				`const batch = await judgeBatch(["state-zero", "state-malformed"], questions, { images: { 0: [${JSON.stringify(IMAGE_ONE)}], 1: "not an image list" }, concurrency: 2, retries: 0 });`,
				"const items = [];",
				"for await (const entry of batch.drainIter({ timeout: 30 })) items.push(entry);",
				"await batch.close();",
				"let unknownImageError;",
				`try { await judgeBatch(["known"], questions, { images: { unknown: [${JSON.stringify(IMAGE_TWO)}] } }); }`,
				"catch (error) { unknownImageError = error.message; }",
				"return JSON.stringify({ items: items.map(([key, item]) => [key, item.ok, item.answers ?? item.error]), unknownImageError });",
			].join("\n");
			const result = await executeJs(cell, {
				cwd: tempDir.path(),
				sessionId: "js-judge-batch-integration",
				session,
				sessionFile: tempDir.join("session.jsonl"),
			});
			expect(result.exitCode).toBe(0);
			const report = JSON.parse(result.output.trim()) as { items: unknown[][]; unknownImageError: string };
			expect(report.items).toHaveLength(2);
			expect(report.items.find(([key]) => key === 0)).toEqual([0, true, YES]);
			expect(report.items.find(([key]) => key === 1)?.[2]).toBe(
				'images for input "1" must be an array of paths or image attachments',
			);
			expect(report.unknownImageError).toBe('images contains unknown input key "unknown"');
			expect(fetch).toHaveBeenCalledTimes(1);
			expect(requests[0]?.state).toEqual(imageState("state-zero", IMAGE_ONE));
		} finally {
			// The JS worker holds the temp cwd open; Windows refuses to remove it until disposal.
			await disposeAllVmContexts();
			tempDir.removeSync();
		}
	});
});

async function runPythonJudgeBatchInSubprocess(tempDir: TempDir): Promise<PythonResult> {
	const repoRoot = path.resolve(import.meta.dir, "../../..");
	const scriptPath = tempDir.join("run-python-judge-batch.ts");
	const resultPath = tempDir.join("python-judge-batch-result.json");
	const sessionFile = tempDir.join("session.jsonl");
	const resolve = (rel: string) => JSON.stringify(path.resolve(import.meta.dir, rel));
	const cellOne = [
		"import json",
		'Q = {"tests": {"type": "bool", "instructions": "Does the request mention tests?"}}',
		'b = judge_batch({"a": "add tests please", "b": "rename a local"}, Q, intent="Classifying: Test idiomacy")',
		"first = await b.drain(timeout=30)",
		"second = await b.drain(timeout=30)",
		"items = sorted(first + second, key=lambda kv: kv[0])",
		"single = await judge('write tests', Q)",
		`image_batch = judge_batch({1.0: "image-float-one", "1": "image-string-one", 1.25: "image-fractional", 2.5: "image-invalid"}, Q, images={1.0: [${JSON.stringify(IMAGE_ONE)}], "1": [${JSON.stringify(IMAGE_TWO)}], 1.25: [${JSON.stringify(IMAGE_TWO)}], 2.5: "not an image list"}, retries=0)`,
		"image_items = [entry async for entry in image_batch.drain_iter(timeout=30)]",
		"image_results = {repr(k): [i.ok, i.answers or i.error] for k, i in image_items}",
		"image_batch.close()",
		"try:",
		'    judge_batch({"known": "state"}, Q, images={"unknown": []})',
		"except ValueError as error:",
		"    unknown_image_error = str(error)",
		"else:",
		'    raise AssertionError("unknown image key was accepted")',
		'print(json.dumps({"id": b.id, "total": b.total, "items": [[k, i.ok, i.answers or i.error] for k, i in items], "single": single, "image_items": image_results, "unknown_image_error": unknown_image_error}))',
	].join("\n");
	const cellTwo = [
		"import json",
		"again = judge_batch.attach(b.id)",
		"rest = await again.drain(timeout=0)",
		'print(json.dumps({"rest": rest, "status": again.status()["done"], "results": sorted(again.results())}))',
		"again.close()",
	].join("\n");
	await Bun.write(
		scriptPath,
		`
import { vi } from "bun:test";
import { NATIVE_JUDGE, NATIVE_JUDGE_SELECTOR, nativeJudgeReply, stubNativeJudge } from ${resolve("../helpers/native-judge.ts")};
import { executePython } from ${resolve("../../src/eval/py/executor.ts")};
import { Settings } from ${resolve("../../src/config/settings.ts")};
import { ModelRegistry } from ${resolve("../../src/config/model-registry.ts")};
import { createInMemoryAuthStorage } from ${resolve("../helpers/agent-session-setup.ts")};

const VISION = { ...NATIVE_JUDGE, input: ["text", "image"] };
const settings = Settings.isolated({ "task.isolation.enabled": false, modelRoles: { judge: NATIVE_JUDGE_SELECTOR } });
const authStorage = createInMemoryAuthStorage();
authStorage.keys.setRuntime(NATIVE_JUDGE.provider, "judge-key");
const modelRegistry = new ModelRegistry(authStorage, "/nonexistent/judgment-batch-py-models.yml");
vi.spyOn(modelRegistry, "getAvailable").mockReturnValue([VISION]);
const { requests } = stubNativeJudge(({ state }) => {
	const text = Array.isArray(state) ? state[0] : state;
	return nativeJudgeReply({ tests: { type: "noul", noul: typeof text === "string" && (text.includes("tests") || text.startsWith("image-")) ? ${YES.tests.bool} : ${NO.tests.bool} } });
});
const session = {
	cwd: ${JSON.stringify(tempDir.path())},
	hasUI: false,
	getSessionFile: () => ${JSON.stringify(sessionFile)},
	getSessionSpawns: () => null,
	settings,
	modelRegistry,
};
const options = {
	cwd: ${JSON.stringify(tempDir.path())},
	sessionId: "py-judge-batch",
	sessionFile: ${JSON.stringify(sessionFile)},
	toolSession: session,
};
const one = await executePython(${JSON.stringify(cellOne)}, options);
const two = await executePython(${JSON.stringify(cellTwo)}, options);
const imageReport = "\\n__IMAGE_BLOCKS__" + JSON.stringify(requests.map(request => request.state).filter(Array.isArray));
await Bun.write(${JSON.stringify(resultPath)}, JSON.stringify({ exitCode: one.exitCode || two.exitCode, output: one.output + "\\n" + two.output + imageReport }));
process.exit(0);
`,
	);
	const child = await $`${process.execPath} ${scriptPath}`
		.cwd(repoRoot)
		.env({ ...process.env, PI_TEST_RUNTIME: "1", OMP_JUDGMENT_CACHE_DB: tempDir.join("judgments.db") })
		.quiet()
		.nothrow();
	if (child.exitCode !== 0) {
		throw new Error(
			child.stderr.toString() ||
				child.stdout.toString() ||
				`Python judge_batch subprocess exited with ${child.exitCode}`,
		);
	}
	return (await Bun.file(resultPath).json()) as PythonResult;
}

describe("judge_batch() Python prelude", () => {
	it("drains across cells and re-attaches by id", async () => {
		using tempDir = TempDir.createSync("omp-eval-judge-batch-py-");
		const result = await runPythonJudgeBatchInSubprocess(tempDir);
		expect(result.exitCode).toBe(0);
		const lines = result.output.trim().split("\n");
		const [one, two] = lines.filter(line => line.startsWith("{")).map(line => JSON.parse(line));
		expect(one).toMatchObject({
			total: 2,
			items: [
				["a", true, YES],
				["b", true, NO],
			],
			single: YES,
			image_items: {
				"1": [true, YES],
				"'1'": [true, YES],
				"1.25": [true, YES],
				"2.5": [false, 'images for input "2.5" must be an array of paths or image attachments'],
			},
			unknown_image_error: 'images contains unknown input key "unknown"',
		});
		expect(String(one.id)).toMatch(/^jdgb-/);
		expect(two).toEqual({ rest: [], status: 2, results: ["a", "b"] });

		const imageReport = lines.find(line => line.startsWith("__IMAGE_BLOCKS__"));
		const imageCaptures = JSON.parse(imageReport?.slice("__IMAGE_BLOCKS__".length) ?? "[]");
		expect(imageCaptures).toHaveLength(3);
		for (const [prompt, original] of [
			["image-float-one", IMAGE_ONE],
			["image-string-one", IMAGE_TWO],
			["image-fractional", IMAGE_TWO],
		] as const) {
			expect(imageCaptures).toContainEqual(imageState(prompt, original));
		}
	});
});

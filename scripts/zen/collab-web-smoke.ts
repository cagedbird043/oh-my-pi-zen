#!/usr/bin/env bun
/**
 * Release gate: bun scripts/zen/collab-web-smoke.ts <staging-directory>
 * Serves the packed web guest and joins a mock session with it in a real Chrome: a page that stays blank, misses
 * a file or throws must not be published. Needs Chrome or Chromium.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import puppeteer from "puppeteer-core";
import { collabWebName, type ReleasePlan } from "./release";

const TIMEOUT_MS = 20_000;
// Page code is text here: this tsconfig has no DOM types.
const PAGE_ERRORS_SCRIPT = `
	const note = message => { document.documentElement.dataset.smokeErrors = (document.documentElement.dataset.smokeErrors ?? "") + message + "\\n"; };
	addEventListener("error", event => note(event.message));
	addEventListener("unhandledrejection", event => note(String(event.reason)));
`;

/** @returns the join link of a mock session whose relay and host run in `child`. */
async function joinLink(child: Bun.Subprocess<"ignore", "pipe", "inherit">): Promise<string> {
	const decoder = new TextDecoder();
	let output = "";
	for await (const chunk of child.stdout) {
		output += decoder.decode(chunk, { stream: true });
		const link = /join link: (\S+)\n/.exec(output)?.[1];
		if (link) return link;
	}
	throw new Error(`The mock host ended without a link:\n${output}`);
}

async function smoke(dist: string, link: string): Promise<void> {
	const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"]
		.map(name => Bun.which(name))
		.find(found => found !== null);
	assert.ok(chrome, "Chrome or Chromium is required");
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const { pathname } = new URL(request.url);
			const file = Bun.file(path.join(dist, pathname === "/" ? "index.html" : pathname));
			return (await file.exists()) ? new Response(file) : new Response("not found", { status: 404 });
		},
	});
	// The page is our own and the runner is discarded; its kernel forbids Chrome's sandbox.
	const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-sandbox"] });
	const problems: string[] = [];
	const page = await browser.newPage();
	page.setDefaultTimeout(TIMEOUT_MS);
	// This repository's puppeteer patch leaves the runtime domain off, so "pageerror" never fires, and evaluates
	// outside the page's own world, which shares only the DOM.
	await page.evaluateOnNewDocument(PAGE_ERRORS_SCRIPT);
	const pageErrors = async (): Promise<string[]> =>
		String(await page.evaluate('document.documentElement.dataset.smokeErrors ?? ""'))
			.split("\n")
			.filter(Boolean);
	page.on("response", response => {
		if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
	});
	try {
		const url = `http://127.0.0.1:${server.port}/`;
		await page.goto(url);
		await page.waitForSelector(".sh-connect input");
		await page.goto(`${url}#${link}`);
		await page.waitForSelector(".sh-transcript pre");
		// The transcript shows a prompt only once the host took it.
		await page.type(".sh-app textarea", "release smoke");
		await page.keyboard.press("Enter");
		await page.waitForFunction('document.querySelector(".sh-transcript")?.textContent.includes("release smoke")');
		await page.click('[aria-label="session menu"]');
		await page.waitForSelector("#sh-session-menu button", { visible: true });
		const worker = String(
			await page.evaluate(
				'navigator.serviceWorker.register("sw.js", { scope: "push/smoke/" }).then(registration => registration.scope)',
			),
		);
		assert.ok(worker.endsWith("/push/smoke/"), "The notification service worker must register");
		assert.deepEqual([...problems, ...(await pageErrors())], []);
	} catch (error) {
		const text = String(await page.evaluate("document.body.innerText").catch(() => ""));
		problems.push(...(await pageErrors().catch(() => [])));
		throw new Error(`Page problems: ${problems.join("; ") || "none"}\nPage text: ${text.slice(0, 2_000)}`, {
			cause: error,
		});
	} finally {
		await browser.close();
		await server.stop(true);
	}
}

const [root] = Bun.argv.slice(2);
assert.ok(root, "Usage: bun scripts/zen/collab-web-smoke.ts <staging-directory>");
const plan = (await Bun.file(path.join(root, "release-plan.json")).json()) as ReleasePlan;
const tarball = plan.packages.find(({ name }) => name === collabWebName)?.tarball;
assert.ok(tarball, `Missing packed ${collabWebName}`);
const work = await fs.mkdtemp(path.join(os.tmpdir(), "zen-collab-web-smoke-"));
const host = Bun.spawn(
	[process.execPath, path.join(import.meta.dir, "../../packages/collab-web/scripts/mock-host.ts"), "--port", "0"],
	{ stdin: "ignore", stdout: "pipe", stderr: "inherit" },
);
try {
	await Bun.$`tar -xzf ${path.join(root, tarball)} --strip-components=1 -C ${work}`.quiet();
	await smoke(path.join(work, "dist"), await joinLink(host));
	console.log(`Collab web smoke passed: ${plan.version}`);
} finally {
	host.kill();
	await fs.rm(work, { recursive: true, force: true });
}

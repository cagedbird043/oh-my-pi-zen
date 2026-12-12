import { describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { ConfigFile } from "@oh-my-pi/pi-coding-agent/config/config-file";
import { getModelsConfigSchema } from "@oh-my-pi/pi-coding-agent/config/models-config-schema-bundle";
import { saveProviderIcon, setConfiguredProviderIcons } from "@oh-my-pi/pi-coding-agent/config/provider-icons";
import { addMCPServer, listMCPServers } from "@oh-my-pi/pi-coding-agent/mcp/config-writer";
import { loadPinnedSessionIds, setSessionPinned } from "@oh-my-pi/pi-coding-agent/session/session-pins";
import { addSSHHost, readSSHConfigFile } from "@oh-my-pi/pi-coding-agent/ssh/config-writer";
import * as agentParser from "@oh-my-pi/pi-coding-agent/task/agents";
import { createAgentFileCache } from "@oh-my-pi/pi-coding-agent/task/discovery-cache";
import { encodeRawPng } from "@oh-my-pi/pi-coding-agent/utils/png-encode";
import { useTempAgentDir } from "./helpers/session-dirs-3";
import { SYMLINKS_USABLE } from "./helpers/symlink-support";

describe.skipIf(!SYMLINKS_USABLE)("linked user state", () => {
	const dirs = useTempAgentDir("omp-shared-state-");

	async function link(name: string) {
		const alias = path.join(dirs.dir, name);
		const target = path.join(dirs.dir, "shared", name);
		await fs.symlink(target, alias, "file");
		return { alias, target };
	}

	it("merges pins from different agent directories into one file", async () => {
		const { alias, target } = await link("session-pins.json");
		const other = path.dirname(target);
		await Promise.all([setSessionPinned("one", true), setSessionPinned("two", true, other)]);
		expect(await fs.readlink(alias)).toBe(target);
		expect(await loadPinnedSessionIds(other)).toEqual(new Set(["one", "two"]));
	});

	it("serializes MCP edits made via an alias and its target", async () => {
		const { alias, target } = await link("mcp.json");
		await Promise.all([
			addMCPServer(alias, "alpha", { type: "stdio", command: "a" }),
			addMCPServer(target, "beta", { type: "stdio", command: "b" }),
		]);
		expect(await fs.readlink(alias)).toBe(target);
		expect((await listMCPServers(target)).sort()).toEqual(["alpha", "beta"]);
	});

	it("adds hosts through the user link but never redirects project writes", async () => {
		const { alias, target } = await link("ssh.json");
		await addSSHHost(alias, "shared", { host: "a.test" });
		const project = path.join(dirs.cwd, "ssh.json");
		await fs.symlink(target, project, "file");
		await addSSHHost(project, "local", { host: "b.test" });
		expect(await fs.readlink(alias)).toBe(target);
		expect((await readSSHConfigFile(target)).hosts).toEqual({ shared: { host: "a.test" } });
		expect((await readSSHConfigFile(project)).hosts?.local.host).toBe("b.test");
	});

	it("keeps a managed models.yml link through migration and stores pictures beside the shared YAML", async () => {
		const { alias, target } = await link("models.yml");
		const legacy = { providers: { local: { baseUrl: "https://local.test/v1" } } };
		await Bun.write(path.join(dirs.dir, "models.json"), JSON.stringify(legacy));
		expect(new ConfigFile("models", getModelsConfigSchema(), alias).tryLoad().value).toMatchObject(legacy);
		expect(await fs.readlink(alias)).toBe(target);
		const picture = path.join(dirs.dir, "picture.png");
		await Bun.write(picture, encodeRawPng(new Uint8Array([255, 0, 0]), 1, 1, 3));
		try {
			await saveProviderIcon(alias, "local", { kind: "image", path: picture });
			expect(await fs.readlink(alias)).toBe(target);
			const config = Bun.YAML.parse(await Bun.file(target).text()) as { providerIcons: { local: string } };
			expect(config).toMatchObject(legacy);
			const icon = config.providerIcons.local;
			expect(path.dirname(icon)).toBe(path.join(await fs.realpath(path.dirname(target)), "provider-icons"));
			expect(await Bun.file(icon).exists()).toBe(true);
		} finally {
			setConfiguredProviderIcons(alias, {});
		}
	});

	it("publishes parsed task agents through a dangling cache link", async () => {
		const { alias, target } = await link("task-agents.bin");
		const file = path.join(dirs.dir, "probe.md");
		await Bun.write(file, "---\nname: probe\ndescription: Cache probe\n---\nShared content");
		const cache = createAgentFileCache(alias);
		await cache.load(file, "user");
		await cache.save();
		expect(await fs.readlink(alias)).toBe(target);
		const parse = spyOn(agentParser, "parseAgent");
		try {
			expect((await createAgentFileCache(target).load(file, "user"))?.systemPrompt).toBe("Shared content");
			expect(parse).not.toHaveBeenCalled();
		} finally {
			parse.mockRestore();
		}
	});
});

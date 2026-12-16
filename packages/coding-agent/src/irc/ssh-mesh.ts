import * as os from "node:os";
import { isRecord, toError } from "@oh-my-pi/pi-utils";
import { buildSshTarget } from "../ssh/utils";
import { AGENT_MESH_VERSION, isMeshHost, lineReader, type MeshDown, type MeshUp } from "./mesh-protocol";

export interface SshMeshTunnel {
	/** The first complete roster, not just a successful spawn, makes a link usable. */
	ready: Promise<void>;
	send(data: string): void;
	close(): void;
}

/** One full-duplex OpenSSH channel per requested alias. No message bytes enter shell syntax. */
export function openSshMesh(
	host: string,
	onMessage: (message: MeshDown, proxyPid: number) => void,
	onClose: (error: Error, connected: boolean) => void,
): SshMeshTunnel {
	if (!isMeshHost(host)) throw new Error(`Invalid SSH agent host: ${host}`);
	let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;
	async function launch(command: string) {
		child = Bun.spawn(
			[
				"ssh",
				"-T",
				"-a",
				"-x",
				"-o",
				"BatchMode=yes",
				"-o",
				"ClearAllForwardings=yes",
				"-o",
				"ConnectTimeout=10",
				"-o",
				"ServerAliveInterval=15",
				"-o",
				"ServerAliveCountMax=2",
				buildSshTarget(undefined, host),
				command,
			],
			{ stdin: "pipe", stdout: "pipe", stderr: "pipe" },
		);
		return Promise.all([child.exited, diagnostics(child.stderr), receive(child.stdout)]);
	}
	const ready = Promise.withResolvers<void>();
	let connected = false;
	let closed = false;
	let pid: number | undefined;
	const timer = setTimeout(() => close("Timed out waiting for the remote omp roster."), 20_000);
	timer.unref();
	function close(reason: string): void {
		if (closed) return;
		closed = true;
		clearTimeout(timer);
		child?.kill();
		const error = new Error(`SSH agent mesh (${host}): ${reason}`);
		if (!connected) ready.reject(error);
		onClose(error, connected);
	}
	function send(data: string): void {
		if (closed || !child) return;
		try {
			child.stdin.write(data);
			const flush = child.stdin.flush();
			if (typeof flush !== "number") void flush.catch(error => close(toError(error).message));
		} catch (error) {
			close(toError(error).message);
		}
	}
	const onFrame = (message: unknown) => {
		if (closed || !isRecord(message)) return;
		if (pid === undefined) {
			if (message.t !== "ssh") return; // Some login shells print a banner.
			if (message.version !== AGENT_MESH_VERSION || typeof message.pid !== "number") {
				close("Incompatible remote omp agent mesh. Update both installations.");
				return;
			}
			pid = message.pid;
			// Advertise a return route, never a local transcript path the other host could open.
			const origin = os.hostname();
			const state: MeshUp = {
				t: "state",
				state: {
					project: `ssh://${origin}`,
					title: `SSH ${origin}/${process.pid}`,
					sessionFile: null,
					status: "unknown",
					agents: [],
				},
			};
			send(`${JSON.stringify(state)}\n`);
			return;
		}
		onMessage(message as unknown as MeshDown, pid);
		if (!connected && message.t === "roster") {
			connected = true;
			clearTimeout(timer);
			ready.resolve();
		}
	};
	// Drain diagnostics concurrently, keeping only the end of a noisy login banner.
	const diagnostics = async (stream: ReadableStream<Uint8Array>) => {
		let tail = "";
		const decoder = new TextDecoder();
		for await (const chunk of stream) tail = (tail + decoder.decode(chunk, { stream: true })).slice(-2048);
		return tail.trim();
	};
	const receive = async (stream: ReadableStream<Uint8Array>) => {
		const read = lineReader(onFrame);
		for await (const chunk of stream) read(chunk);
	};
	const run = async () => {
		const command = "omp --ssh-agent-mesh";
		let [code, stderr] = await launch(command);
		// Non-interactive POSIX shells often omit Bun's global bin directory.
		// Only retry command-not-found before the handshake, never a live session.
		if (!closed && pid === undefined && code === 127) {
			[code, stderr] = await launch(`env PATH="$PATH:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin" ${command}`);
		}
		close(stderr || `Connection closed (exit ${code}). Check that ssh ${host} omp --version works.`);
	};
	void run().catch(error => close(toError(error).message));
	return { ready: ready.promise, send, close: () => close("Connection closed.") };
}

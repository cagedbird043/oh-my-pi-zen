import { closeDaemonClient, daemonClient } from "../daemon/client";
import { type DaemonClient, type DaemonTunnel, GLOBAL_SCOPE } from "../daemon/protocol";
import { AGENT_MESH_KIND, AGENT_MESH_ROOM_KEY, AGENT_MESH_VERSION } from "./mesh-protocol";

/** The SSH helper joins exactly the same room as an interactive instance, under its own PID. */
export async function openMeshTunnel(
	client: DaemonClient,
	signal?: AbortSignal,
): Promise<{ lease?: string; tunnel: DaemonTunnel }> {
	const { lease, unit } = await client.open(
		{
			kind: AGENT_MESH_KIND,
			scope: GLOBAL_SCOPE,
			key: AGENT_MESH_ROOM_KEY,
			label: "agent mesh",
		},
		signal,
	);
	try {
		return { lease, tunnel: await client.attach(unit.id, undefined, signal) };
	} catch (error) {
		if (lease) void client.release(lease).catch(() => {});
		throw error;
	}
}

/** A dedicated SSH exec channel, not a login shell or a second OMP session. */
export async function serveMeshStdio(): Promise<void> {
	const client = await daemonClient();
	try {
		if (client.welcome.caps[AGENT_MESH_KIND] !== AGENT_MESH_VERSION) {
			throw new Error("Remote omp daemon does not support this agent mesh version.");
		}
		const { tunnel } = await openMeshTunnel(client);
		try {
			process.stdout.write(`${JSON.stringify({ t: "ssh", version: AGENT_MESH_VERSION, pid: process.pid })}\n`);
			tunnel.start(
				chunk => process.stdout.write(chunk),
				() => process.stdin.destroy(),
			);
			for await (const chunk of process.stdin) {
				if (!tunnel.send(chunk)) await tunnel.drained();
			}
		} finally {
			tunnel.close();
		}
	} finally {
		// This process owns no other leases; closing the client also releases the room.
		await closeDaemonClient();
	}
}

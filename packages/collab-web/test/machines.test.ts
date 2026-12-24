import { expect, test } from "bun:test";
import type { CollabDeviceSession } from "@oh-my-pi/pi-wire";
import { sortSessions } from "../src/components/home/MachineCard";
import { destinationOf } from "../src/lib/machines";

test("a pasted pairing link pairs, as the same link opened in the address bar does", () => {
	const pairing = { kind: "pair", link: "relay.example/r/room.key" } as const;
	expect(destinationOf("pair/relay.example/r/room.key")).toEqual(pairing);
	expect(destinationOf("https://web.example/app/#pair/relay.example/r/room.key")).toEqual(pairing);
	expect(destinationOf("open/machine/instance")).toEqual({
		kind: "open",
		machineId: "machine",
		instanceId: "instance",
	});
	const session = "https://web.example/#relay.example/r/room.key";
	expect(destinationOf(session)).toEqual({ kind: "session", link: session });
});

test("sessions waiting for an answer come first, then those at work", () => {
	const session = (instanceId: string, change: Partial<CollabDeviceSession>): CollabDeviceSession => ({
		instanceId,
		title: instanceId,
		cwd: "~",
		busy: false,
		input: null,
		access: "control",
		startedAt: 0,
		...change,
	});
	const sorted = sortSessions([
		session("idle", { startedAt: 9 }),
		session("busy-old", { busy: true, startedAt: 1 }),
		session("busy-new", { busy: true, startedAt: 2 }),
		session("asks", { busy: true, input: "ask" }),
	]);
	expect(sorted.map(({ instanceId }) => instanceId)).toEqual(["asks", "busy-new", "busy-old", "idle"]);
});

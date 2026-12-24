// Shows notifications of one paired machine; its scope, `push/<machine id>/`, says which. It never handles requests.
const machineId = self.registration.scope.split("/").at(-2);
const TEXT = {
	test: "Notifications are on",
	done: "Finished",
	error: "Stopped with an error",
	input: "Waiting for your answer",
};

self.addEventListener("install", () => self.skipWaiting());

/** Whether the page in front already shows this session. */
async function onScreen(instanceId) {
	// Safari withdraws the permission when a message shows nothing.
	if (/AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent)) return false;
	const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
	const page = pages.find(candidate => candidate.focused);
	if (!page) return false;
	const { port1, port2 } = new MessageChannel();
	return new Promise(resolve => {
		port1.onmessage = event => resolve(event.data === true);
		setTimeout(() => resolve(false), 1000);
		page.postMessage({ type: "omp-is-open", machineId, instanceId }, [port2]);
	});
}

async function show({ kind, machine, title, instanceId }) {
	if (instanceId && (await onScreen(instanceId))) return;
	// Session titles may start with an icon-font character the system cannot draw.
	const name = title?.replace(/\p{Co}/gu, "").trim();
	const text = TEXT[kind] ?? "Needs your attention";
	const root = new URL("../../", self.registration.scope);
	await self.registration.showNotification(name || machine, {
		body: name ? `${text} · ${machine}` : text,
		icon: new URL("favicon-192x192.png", root).href,
		tag: instanceId ?? "omp",
		renotify: true,
		data: { instanceId },
	});
}

self.addEventListener("push", event => event.waitUntil(show(event.data.json())));

async function open(instanceId) {
	const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
	const page = pages.find(candidate => candidate.visibilityState === "visible") ?? pages[0];
	if (page) {
		await page.focus();
		page.postMessage({ type: "omp-open", machineId, instanceId });
		return;
	}
	const target = instanceId ? `#open/${machineId}/${instanceId}` : "";
	await self.clients.openWindow(new URL(`../../${target}`, self.registration.scope));
}

self.addEventListener("notificationclick", event => {
	event.notification.close();
	event.waitUntil(open(event.notification.data?.instanceId));
});

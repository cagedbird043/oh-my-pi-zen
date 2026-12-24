import type { ImageContent } from "@oh-my-pi/pi-wire";
import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentDrawer } from "./components/agents/AgentDrawer";
import { AgentsPanel } from "./components/agents/AgentsPanel";
import { Banners } from "./components/shell/Banners";
import { CommandRuns } from "./components/shell/CommandRuns";
import { PanelHost } from "./components/panels/PanelHost";
import { Composer, type ComposerDraft } from "./components/shell/Composer";
import { ConnectScreen } from "./components/shell/ConnectScreen";
import { HeaderBar } from "./components/shell/HeaderBar";
import { Toasts } from "./components/shell/Toasts";
import { Transcript } from "./components/transcript/Transcript";
import { GuestClient } from "./lib/client";
import { destinationOf, loadMachines, type Machine, saveMachines } from "./lib/machines";
import type { OpenPanel } from "./lib/panels";
import { useGuestSnapshot } from "./lib/use-guest";
import { setHostImageLoader } from "./rich/embeds";
import type { ToolRenderHost } from "./tool-render";
import "./components/shell/shell.css";

const NAME_KEY = "omp.collab.name";
/** Widths at which shell.css draws the agents rail over the panel instead of beside it. */
const RAIL_OVERLAY = "(max-width: 900px)";

/** A session of a paired machine. */
interface SessionRef {
	machineId: string;
	instanceId: string;
}

interface Creds {
	link: string;
	name: string;
}

function storedName(): string {
	try {
		return localStorage.getItem(NAME_KEY) ?? "guest";
	} catch {
		return "guest";
	}
}

/** Deep link = everything after the FIRST `#` (legacy links carry a second `#` inside the fragment). */
function hashLink(): string | null {
	const href = window.location.href;
	const i = href.indexOf("#");
	if (i < 0 || i + 1 >= href.length) return null;
	return href.slice(i + 1);
}

export function App(): ReactNode {
	const [client, setClient] = useState<GuestClient | null>(null);
	const [connectError, setConnectError] = useState<string | null>(null);
	const credsRef = useRef<Creds | null>(null);
	const [machines, setMachines] = useState(loadMachines);
	const [pairing, setPairing] = useState<string | null>(null);
	const [wanted, setWanted] = useState<SessionRef | null>(null);
	/** The session on screen, when a paired machine opened it; stays through its room changes. */
	const openedRef = useRef<SessionRef | null>(null);

	const connect = useCallback((link: string, name: string, moved = false): void => {
		let next: GuestClient;
		try {
			next = new GuestClient(link, name, { awaitRoom: moved });
		} catch (err) {
			setConnectError(err instanceof Error ? err.message : String(err));
			return;
		}
		next.connect();
		setHostImageLoader(async src => {
			const { data, mimeType } = await next.query("image", { src });
			return `data:${mimeType};base64,${data}`;
		});
		try {
			localStorage.setItem(NAME_KEY, name);
		} catch {
			// storage unavailable (private mode) — non-fatal
		}
		credsRef.current = { link, name };
		// The room this guest was moved from is gone; Back must not lead there.
		if (moved) history.replaceState(null, "", `#${link}`);
		else window.location.hash = link;
		setConnectError(null);
		setClient(prev => {
			prev?.close();
			return next;
		});
	}, []);

	const leave = useCallback((): void => {
		credsRef.current = null;
		openedRef.current = null;
		setClient(prev => {
			prev?.close();
			return null;
		});
		history.replaceState(null, "", window.location.pathname + window.location.search);
	}, []);

	const rejoin = useCallback((): void => {
		const creds = credsRef.current;
		if (creds) connect(creds.link, creds.name);
	}, [connect]);

	const follow = useCallback((link: string): void => connect(link, storedName(), true), [connect]);

	/** Joins, pairs or opens whatever a link or the address leads to. */
	const visit = useCallback(
		(text: string, name = storedName()): void => {
			const destination = destinationOf(text);
			if (destination.kind === "session") {
				openedRef.current = null;
				connect(destination.link, name);
				return;
			}
			leave();
			if (destination.kind === "pair") setPairing(destination.link);
			else setWanted(destination);
		},
		[connect, leave],
	);

	const openSession = useCallback(
		(machine: Machine, link: string, instanceId: string): void => {
			setWanted(null);
			openedRef.current = { machineId: machine.id, instanceId };
			connect(link, storedName());
		},
		[connect],
	);

	const addMachine = useCallback((): void => {
		setPairing(null);
		setMachines(loadMachines());
	}, []);

	const forgetMachine = useCallback(({ id }: Machine): void => {
		const left = loadMachines().filter(machine => machine.id !== id);
		saveMachines(left);
		setMachines(left);
	}, []);

	// A notification asks what is on screen, or was clicked.
	useEffect(() => {
		const worker = navigator.serviceWorker;
		if (!worker) return;
		const listen = ({ data, ports }: MessageEvent<{ type: string } & SessionRef>): void => {
			const opened = openedRef.current;
			const shown = opened?.machineId === data.machineId && opened.instanceId === data.instanceId;
			if (data.type === "omp-is-open") ports[0]?.postMessage(shown);
			else if (data.type === "omp-open" && data.instanceId && !shown) {
				leave();
				setWanted({ machineId: data.machineId, instanceId: data.instanceId });
			}
		};
		worker.addEventListener("message", listen);
		worker.startMessages();
		return () => worker.removeEventListener("message", listen);
	}, [leave]);

	// Visual Viewport: adjust app height to fit screen space when mobile keyboard opens.
	useEffect(() => {
		const vv = window.visualViewport;
		if (!vv) return;

		const updateHeight = () => {
			document.documentElement.style.setProperty("--viewport-height", `${vv.height}px`);
			window.scrollTo(0, 0);
		};

		updateHeight();
		vv.addEventListener("resize", updateHeight);
		vv.addEventListener("scroll", updateHeight);

		return () => {
			vv.removeEventListener("resize", updateHeight);
			vv.removeEventListener("scroll", updateHeight);
		};
	}, []);

	// Deep link: a page load with a hash auto-connects, and so does going back or forward to one.
	useEffect(() => {
		const follow = (): void => {
			const link = hashLink();
			if (link === (credsRef.current?.link ?? null)) return;
			if (link) visit(link);
			else leave();
		};
		follow();
		window.addEventListener("hashchange", follow);
		return () => window.removeEventListener("hashchange", follow);
	}, [visit, leave]);

	useEffect(() => {
		if (!client) document.title = "omp collab";
	}, [client]);

	if (!client) {
		return (
			<ConnectScreen
				defaultName={storedName()}
				error={connectError}
				onConnect={visit}
				pairing={pairing}
				onPaired={addMachine}
				onPairingCancelled={() => setPairing(null)}
				machines={machines}
				wanted={wanted}
				onOpen={openSession}
				onForget={forgetMachine}
			/>
		);
	}
	return <Session client={client} onLeave={leave} onRejoin={rejoin} onMoved={follow} />;
}

interface SessionProps {
	client: GuestClient;
	onLeave(): void;
	onRejoin(): void;
	/** The host switched sessions and carries this guest on in another room. */
	onMoved(link: string): void;
}

function Session({ client, onLeave, onRejoin, onMoved }: SessionProps): ReactNode {
	const snap = useGuestSnapshot(client);
	const [railOpen, setRailOpen] = useState(false);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const autoOpenedRef = useRef(false);
	const [panel, setPanel] = useState<OpenPanel | null>(null);
	const [draft, setDraft] = useState<ComposerDraft | null>(null);
	const closePanel = useCallback(() => setPanel(null), []);
	const takeDraft = useCallback((text: string, images: readonly ImageContent[]) => setDraft({ text, images }), []);
	const { movedTo } = snap;
	useEffect(() => {
		if (!movedTo) return;
		setPanel(null);
		setSelectedId(null);
		onMoved(movedTo);
	}, [movedTo, onMoved]);

	const subCount = useMemo(() => snap.agents.filter(a => a.kind === "sub").length, [snap.agents]);

	// Task-card agent chips drill into the same drawer the rail uses.
	const agentIds = useMemo(() => new Set(snap.agents.map(a => a.id)), [snap.agents]);
	const toolHost = useMemo<ToolRenderHost>(
		() => ({
			hasAgent: id => agentIds.has(id),
			openAgent: id => {
				if (agentIds.has(id)) setSelectedId(id);
			},
		}),
		[agentIds],
	);

	// Auto-open the rail the first time a subagent appears.
	useEffect(() => {
		if (subCount > 0 && !autoOpenedRef.current) {
			autoOpenedRef.current = true;
			// On a phone the rail covers the composer, so only the user opens it there.
			if (!window.matchMedia(RAIL_OVERLAY).matches) setRailOpen(true);
		}
	}, [subCount]);

	const title = snap.state?.sessionName ?? snap.header?.title ?? "session";
	useEffect(() => {
		// The browser draws its tab titles without web fonts: drop icon-font characters there.
		document.title = `${title.replace(/\p{Co}/gu, "").trim()} · omp collab`;
	}, [title]);

	const drawerAgent = selectedId != null ? snap.agents.find(a => a.id === selectedId) : undefined;
	const toggleRail = useCallback(() => setRailOpen(open => !open), []);
	const closeDrawer = useCallback(() => setSelectedId(null), []);

	return (
		<div className="sh-app">
			<div className="sh-ambient" />
			<HeaderBar
				client={client}
				panels={snap.panels && snap.phase === "live"}
				onOpenPanel={setPanel}
				header={snap.header}
				state={snap.state}
				phase={snap.phase}
				readOnly={snap.readOnly}
				subCount={subCount}
				railOpen={railOpen}
				onToggleRail={toggleRail}
				onLeave={onLeave}
			/>
			<main className="sh-main">
				<section className="sh-panel" data-rail={railOpen ? "true" : "false"}>
					<div className="sh-transcript">
						<Transcript
							entries={snap.entries}
							stream={snap.stream}
							streamDone={snap.streamDone}
							activeTools={snap.activeTools}
							working={snap.working}
							host={toolHost}
							phase={snap.phase}
							history={snap.history}
							onLoadEarlier={client.loadEarlier}
						/>
					</div>
					<CommandRuns client={client} runs={snap.commandRuns} />
					<Composer
						client={client}
						phase={snap.phase}
						readOnly={snap.readOnly}
						uiRequest={snap.uiRequest}
						working={snap.working}
						queuedMessageCount={snap.state?.queuedMessageCount ?? 0}
						commands={snap.commands}
						onOpenPanel={snap.panels ? setPanel : undefined}
						draft={draft}
					/>
				</section>
				{railOpen && (
					<>
						<div className="sh-rail-backdrop" onClick={() => setRailOpen(false)} />
						<aside className="sh-rail">
							<AgentsPanel
								agents={snap.agents}
								progress={snap.progress}
								lifecycle={snap.lifecycle}
								selectedId={selectedId}
								onSelect={setSelectedId}
							/>
						</aside>
					</>
				)}
			</main>
			{drawerAgent && (
				<>
					<div className="ag-drawer-backdrop" onClick={closeDrawer} />
					<AgentDrawer
						agent={drawerAgent}
						progress={snap.progress.get(drawerAgent.id)}
						lifecycle={snap.lifecycle.get(drawerAgent.id)}
						client={client}
						readOnly={snap.readOnly}
						host={toolHost}
						onClose={closeDrawer}
					/>
				</>
			)}
			{panel && (
				<PanelHost panel={panel} client={client} state={snap.state} onDraft={takeDraft} onClose={closePanel} />
			)}
			<Banners
				phase={movedTo ? "connecting" : snap.phase}
				endedReason={snap.endedReason}
				loading={snap.loading}
				onRejoin={onRejoin}
				onNewLink={onLeave}
				paired={loadMachines().length > 0}
			/>
			<Toasts notices={snap.notices} />
		</div>
	);
}

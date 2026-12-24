import type { ImageContent, SessionState } from "@oh-my-pi/pi-wire";
import type { ReactNode } from "react";
import type { GuestClient } from "../../lib/client";
import type { OpenPanel } from "../../lib/panels";
import { BtwPanel } from "./BtwPanel";
import { ModelPanel } from "./ModelPanel";
import { SessionsPanel } from "./SessionsPanel";
import { SettingsPanel } from "./SettingsPanel";
import { TreePanel } from "./TreePanel";

export interface PanelHostProps {
	panel: OpenPanel;
	client: GuestClient;
	state: SessionState | null;
	onDraft(text: string, images: readonly ImageContent[]): void;
	onClose(): void;
}

export function PanelHost({ panel, client, state, onDraft, onClose }: PanelHostProps): ReactNode {
	switch (panel.kind) {
		case "model":
			return <ModelPanel client={client} state={state} onClose={onClose} />;
		case "sessions":
			return <SessionsPanel client={client} onClose={onClose} />;
		case "tree":
			return <TreePanel client={client} onDraft={onDraft} onClose={onClose} />;
		case "btw":
			return <BtwPanel client={client} question={panel.question} onClose={onClose} />;
		case "settings":
			return <SettingsPanel client={client} onClose={onClose} />;
	}
}

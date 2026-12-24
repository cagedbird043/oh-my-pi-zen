import type { CollabModelChoice, SessionState } from "@oh-my-pi/pi-wire";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import type { GuestClient } from "../../lib/client";
import { matchesWords, Panel, PanelStatus, SearchField } from "./Panel";
import { useQuery } from "./use-query";

export function ModelPanel({
	client,
	state,
	onClose,
}: {
	client: GuestClient;
	state: SessionState | null;
	onClose(): void;
}): ReactNode {
	const [query, setQuery] = useState("");
	// The levels on offer depend on the model, so a switch asks again.
	const { data, error } = useQuery(
		client,
		"models",
		{},
		`${state?.model?.provider}/${state?.model?.id} ${state?.thinkingLevel}`,
	);
	const groups = useMemo(() => {
		const byProvider = new Map<string, CollabModelChoice[]>();
		for (const model of data?.models ?? []) {
			if (!matchesWords(`${model.name} ${model.selector}`, query)) continue;
			const group = byProvider.get(model.provider);
			if (group) group.push(model);
			else byProvider.set(model.provider, [model]);
		}
		return [...byProvider];
	}, [data, query]);

	return (
		<Panel
			title="Model"
			onClose={onClose}
			tools={
				<>
					{data && data.efforts.length > 0 && (
						<div className="pn-segments" role="radiogroup" aria-label="Reasoning effort">
							{data.efforts.map(effort => (
								<button
									key={effort}
									type="button"
									role="radio"
									aria-checked={effort === data.effort}
									onClick={() => client.sendCommand(`/effort ${effort}`)}
								>
									{effort}
								</button>
							))}
						</div>
					)}
					<SearchField value={query} placeholder="Search models" onChange={setQuery} />
				</>
			}
		>
			{!data ? (
				<PanelStatus error={error} />
			) : groups.length === 0 ? (
				<PanelStatus error={error} empty="No model matches." />
			) : (
				groups.map(([provider, models]) => (
					<section key={provider}>
						<h3 className="pn-group">{provider}</h3>
						{models.map(model => {
							const current = model.selector === data.current;
							return (
								<button
									key={model.selector}
									type="button"
									className="pn-row"
									aria-current={current || undefined}
									onClick={() => {
										if (!current) client.sendCommand(`/switch ${model.selector}`);
										onClose();
									}}
								>
									<span className="pn-row-main">{model.name}</span>
									{model.name !== model.selector.slice(provider.length + 1) && (
										<span className="pn-row-sub">{model.selector.slice(provider.length + 1)}</span>
									)}
									{current && <Check size={14} className="pn-row-mark" />}
								</button>
							);
						})}
					</section>
				))
			)}
		</Panel>
	);
}

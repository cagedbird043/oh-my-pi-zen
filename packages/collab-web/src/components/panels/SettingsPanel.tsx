import type { CollabSetting, CollabSettingValue } from "@oh-my-pi/pi-wire";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import type { GuestClient } from "../../lib/client";
import { matchesWords, Panel, PanelStatus, SearchField } from "./Panel";
import { errorText, useQuery } from "./use-query";

type Change = (value: CollabSettingValue | null) => void;

function TextSetting({ setting, id, onChange }: { setting: CollabSetting; id: string; onChange: Change }): ReactNode {
	const saved = typeof setting.value === "string" ? setting.value : "";
	const [draft, setDraft] = useState(saved);
	const [base, setBase] = useState(saved);
	if (base !== saved) {
		setBase(saved);
		setDraft(saved);
	}
	const commit = (): void => {
		if (draft !== saved) onChange(draft === "" ? null : draft);
	};
	return (
		<input
			id={id}
			className="pn-input"
			value={draft}
			onChange={event => setDraft(event.target.value)}
			onBlur={commit}
			onKeyDown={event => {
				if (event.key === "Enter" && !event.nativeEvent.isComposing) commit();
			}}
			spellCheck={false}
		/>
	);
}

function SettingControl({
	setting,
	id,
	onChange,
}: {
	setting: CollabSetting;
	id: string;
	onChange: Change;
}): ReactNode {
	const { value, options = [] } = setting;
	switch (setting.kind) {
		case "boolean":
			return (
				<input
					id={id}
					type="checkbox"
					role="switch"
					className="pn-switch"
					checked={value === true}
					onChange={event => onChange(event.target.checked)}
				/>
			);
		case "choice":
			return (
				<select
					id={id}
					className="pn-input"
					value={typeof value === "string" ? value : ""}
					onChange={event => onChange(event.target.value)}
				>
					{/* A value set outside the list still shows; picking it again changes nothing. */}
					{!options.some(option => option.value === value) && (
						<option value={typeof value === "string" ? value : ""} disabled>
							{typeof value === "string" ? value : "not set"}
						</option>
					)}
					{options.map(option => (
						<option key={option.value} value={option.value}>
							{option.label}
						</option>
					))}
				</select>
			);
		case "multi": {
			const picked = Array.isArray(value) ? value : [];
			return (
				<div className="pn-multi" id={id} role="group" aria-label={setting.label}>
					{options.map(option => (
						<label key={option.value} className="pn-check" title={option.description}>
							<input
								type="checkbox"
								checked={picked.includes(option.value)}
								onChange={event =>
									onChange(
										event.target.checked
											? [...picked, option.value]
											: picked.filter(choice => choice !== option.value),
									)
								}
							/>
							{option.label}
						</label>
					))}
				</div>
			);
		}
		default:
			return <TextSetting setting={setting} id={id} onChange={onChange} />;
	}
}

export function SettingsPanel({ client, onClose }: { client: GuestClient; onClose(): void }): ReactNode {
	const [query, setQuery] = useState("");
	const [tab, setTab] = useState<string | null>(null);
	const [failure, setFailure] = useState<{ path: string; message: string } | null>(null);
	const { data, error, replace } = useQuery(client, "settings", {});
	const tabs = useMemo(() => [...new Set(data?.settings.map(setting => setting.tab))], [data]);
	const openTab = tab ?? tabs[0];
	const groups = useMemo(() => {
		const byGroup = new Map<string, CollabSetting[]>();
		for (const setting of data?.settings ?? []) {
			// A search looks through every tab.
			if (query) {
				if (!matchesWords(`${setting.label} ${setting.path} ${setting.description}`, query)) continue;
			} else if (setting.tab !== openTab) continue;
			const name = query ? [setting.tab, setting.group].filter(Boolean).join(" · ") : (setting.group ?? "");
			const group = byGroup.get(name);
			if (group) group.push(setting);
			else byGroup.set(name, [setting]);
		}
		return [...byGroup];
	}, [data, query, openTab]);

	const change = async (path: string, value: CollabSettingValue | null): Promise<void> => {
		setFailure(null);
		try {
			replace(await client.query("set-setting", { path, value }));
		} catch (changeError) {
			setFailure({ path, message: errorText(changeError) });
		}
	};

	return (
		<Panel
			title="Host settings"
			onClose={onClose}
			tools={
				<>
					<SearchField value={query} placeholder="Search settings" onChange={setQuery} />
					{!query && tabs.length > 0 && (
						<div className="pn-tabs" role="tablist" aria-label="Setting sections">
							{tabs.map(name => (
								<button
									key={name}
									type="button"
									role="tab"
									aria-selected={name === openTab}
									onClick={() => setTab(name)}
								>
									{name}
								</button>
							))}
						</div>
					)}
				</>
			}
			footer={
				<span className="pn-note">
					Changes are saved on the host at once. Keys and a few list editors stay in its terminal.
				</span>
			}
		>
			{!data ? (
				<PanelStatus error={error} />
			) : groups.length === 0 ? (
				<PanelStatus error={error} empty="No setting matches." />
			) : (
				groups.map(([name, settings]) => (
					<section key={name}>
						{name && <h3 className="pn-group">{name}</h3>}
						{settings.map(setting => {
							const id = `pn-${setting.path}`;
							return (
								<div key={setting.path} className={`pn-setting pn-setting-${setting.kind}`}>
									<div className="pn-setting-text">
										<label htmlFor={id}>{setting.label}</label>
										<p>{setting.description}</p>
										{setting.warning && <p className="pn-warning">{setting.warning}</p>}
										{failure?.path === setting.path && <p className="pn-error">{failure.message}</p>}
									</div>
									<SettingControl
										setting={setting}
										id={id}
										onChange={value => void change(setting.path, value)}
									/>
								</div>
							);
						})}
					</section>
				))
			)}
		</Panel>
	);
}

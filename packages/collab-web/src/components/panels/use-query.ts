import type { CollabQueryKind, CollabQueryMap } from "@oh-my-pi/pi-wire";
import { useCallback, useEffect, useRef, useState } from "react";
import type { GuestClient } from "../../lib/client";

export function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export interface QueryState<T> {
	data: T | null;
	error: string | null;
	/** Ask again; the shown data stays until the new answer lands. */
	reload(): void;
	/** Show an answer another request already brought. */
	replace(data: T): void;
}

/** Asks the host when the panel opens, and again whenever `requestKey` changes. */
export function useQuery<K extends CollabQueryKind>(
	client: GuestClient,
	kind: K,
	request: CollabQueryMap[K]["request"],
	requestKey: string | number | boolean = "",
): QueryState<CollabQueryMap[K]["result"]> {
	const [data, setData] = useState<CollabQueryMap[K]["result"] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [round, setRound] = useState(0);
	const requestRef = useRef(request);
	requestRef.current = request;
	useEffect(() => {
		const abort = new AbortController();
		setError(null);
		client.query(kind, requestRef.current, { signal: abort.signal }).then(
			result => {
				if (!abort.signal.aborted) setData(result);
			},
			(failure: unknown) => {
				if (!abort.signal.aborted) setError(errorText(failure));
			},
		);
		return () => abort.abort();
	}, [client, kind, requestKey, round]);
	const reload = useCallback(() => setRound(current => current + 1), []);
	const replace = useCallback((next: CollabQueryMap[K]["result"]) => setData(next), []);
	return { data, error, reload, replace };
}

/**
 * Images and pages a reply embeds. A reply may quote text from anywhere, and fetching an address it names tells that
 * server who reads the session (and whatever the address itself carries), so nothing remote loads by itself: the
 * reader asks for it. Files on the host arrive over the encrypted session, `data:` images are already here.
 */
import { escapeHtml } from "../lib/format";

interface Embed {
	page: boolean;
	src: string;
	label: string;
	width?: number;
}

/** Loads an image file of the host by the path a reply names, as a `data:` URL. */
export type HostImageLoader = (src: string) => Promise<string>;

let loadHostImage: HostImageLoader | undefined;
/** Host images shown before, so a re-rendered reply draws them at once. */
const hostImages = new Map<string, string>();
/** Remote embeds the reader asked for; they stay open when the reply re-renders. */
const allowed = new Set<string>();

export function setHostImageLoader(loader: HostImageLoader | undefined): void {
	loadHostImage = loader;
	hostImages.clear();
	allowed.clear();
}

function readEmbed(placeholder: HTMLElement): Embed | undefined {
	const { embed, src, label } = placeholder.dataset;
	if (embed === undefined) return src ? { page: false, src, label: label ?? "" } : undefined;
	// A parsed document has no browsing context: its elements load nothing.
	const element = new DOMParser().parseFromString(embed, "text/html").body.firstElementChild;
	const source = element?.getAttribute("src")?.trim();
	if (!element || !source) return undefined;
	const page = element.localName === "iframe";
	const width = /^(\d+)(?:px)?$/.exec(element.getAttribute("width") ?? "")?.[1];
	return {
		page,
		src: source,
		label: element.getAttribute(page ? "title" : "alt")?.trim() ?? "",
		...(width ? { width: Number(width) } : {}),
	};
}

function showImage(placeholder: HTMLElement, embed: Embed, url: string): void {
	const image = document.createElement("img");
	image.className = "rx-embed-image";
	image.alt = embed.label;
	image.referrerPolicy = "no-referrer";
	if (embed.width) image.style.width = `${embed.width}px`;
	image.dataset.rx = "zoom";
	image.onerror = () => showNote(placeholder, embed, "could not be loaded");
	image.src = url;
	placeholder.replaceChildren(image);
}

function showNote(placeholder: HTMLElement, embed: Embed, note: string): void {
	placeholder.innerHTML = `<span class="rx-embed-note"><span class="rx-embed-name">${escapeHtml(embed.label || embed.src.slice(0, 200))}</span> <span class="rx-embed-why">${escapeHtml(note)}</span></span>`;
}

function showPage(placeholder: HTMLElement, embed: Embed, url: URL): void {
	const frame = document.createElement("iframe");
	frame.className = "rx-embed-page";
	frame.title = embed.label || url.host;
	// Scripts run in an opaque origin: the page can reach neither this session nor its own cookies.
	frame.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");
	frame.referrerPolicy = "no-referrer";
	frame.src = url.href;
	placeholder.replaceChildren(frame);
}

function remoteUrl(src: string): URL | undefined {
	const url = URL.parse(src);
	return url && (url.protocol === "https:" || url.protocol === "http:") ? url : undefined;
}

export function fillEmbed(placeholder: HTMLElement): void {
	const embed = readEmbed(placeholder);
	if (!embed) return;
	const { src, page, label } = embed;
	const remote = remoteUrl(src);
	if (remote) {
		if (allowed.has(src)) {
			if (page) showPage(placeholder, embed, remote);
			else showImage(placeholder, embed, remote.href);
			return;
		}
		placeholder.innerHTML = `<span class="rx-embed-ask"><span class="rx-embed-name">${escapeHtml(label || (page ? "Web page" : "Image"))}</span> <span class="rx-embed-host">${escapeHtml(remote.host)}</span> <button type="button" data-rx="embed">${page ? "Show page" : "Load image"}</button> <a href="${escapeHtml(remote.href)}" target="_blank" rel="noopener noreferrer">Open</a></span>`;
		return;
	}
	if (page) {
		showNote(placeholder, embed, "is a page on the host; open it there");
		return;
	}
	if (/^data:image\//i.test(src)) {
		showImage(placeholder, embed, src);
		return;
	}
	const known = hostImages.get(src);
	if (known) {
		showImage(placeholder, embed, known);
		return;
	}
	if (/^data:/i.test(src) || !loadHostImage) {
		showNote(placeholder, embed, "cannot be shown here");
		return;
	}
	showNote(placeholder, embed, "loading from the host…");
	loadHostImage(src).then(
		url => {
			hostImages.set(src, url);
			if (placeholder.isConnected) showImage(placeholder, embed, url);
		},
		(error: unknown) => {
			showNote(placeholder, embed, error instanceof Error ? error.message : String(error));
		},
	);
}

/** The reader asked for a remote embed. */
export function allowEmbed(placeholder: HTMLElement): void {
	const embed = readEmbed(placeholder);
	if (!embed) return;
	allowed.add(embed.src);
	fillEmbed(placeholder);
}

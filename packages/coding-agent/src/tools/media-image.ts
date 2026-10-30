/** The image side of media generation: which image models can serve a request, and running it through them. */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
	type FetchImpl,
	type GeneratedImage,
	generateImage,
	type ImageGenerationRequest,
	type ImageGenerationResult,
	isImageGenerationApi,
	type Model,
} from "@oh-my-pi/pi-ai";
import {
	MediaJobUnsettledError,
	OAuthError,
	ProviderHttpError,
	ProviderResponseError,
	ValidationError,
} from "@oh-my-pi/pi-ai/error";
import { getEffectiveTokenCost } from "@oh-my-pi/pi-catalog/models";
import { isEnoent, parseImageMetadata, ptree, truncate, untilAborted } from "@oh-my-pi/pi-utils";
import { cfgOffline } from "../config/auxiliary-model-policy";
import { type RoleChainCandidate, resolveModelRoleValue, resolveRoleChain } from "../config/model-resolver";
import { roleCandidatePool } from "../config/model-roles";
import { isAuthenticated, type ModelRegistry } from "../config/model-registry";
import { settings, type Settings } from "../config/settings";
import type { MediaContext } from "./media-context";
import { journalCompletion } from "../session/model-usage-journal";
import { resolveConfiguredModelTarget } from "../session/role-models";
import { cfgRetryFallbackChains } from "../session/settings";
import type { MediaFile } from "./media/types";
import { mediaDestination } from "./media-files";
import { withJobFollowUp } from "./media-job";
import { resolveReadPath, specialFileKind } from "./path-utils";
import { ToolError } from "./tool-errors";

const IMAGE_TIMEOUT = 3 * 60 * 1000;
const MAX_IMAGE_SIZE = 35 * 1024 * 1024;
/** 单条失败原因的字符上限：网关 HTML 错误页等原始响应体不应整段进入模型与 TUI。 */
const MAX_FAILURE_REASON_CHARS = 300;

/** Aspect ratios an image request accepts. */
export const IMAGE_ASPECT_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9", "3:2", "2:3"] as const;
/** Output sizes an image request accepts. */
export const IMAGE_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;

/** One reference image: a local file, a URL, or base64 data with its type. */
export interface ImageInput {
	path?: string;
	url?: string;
	data?: string;
	mime_type?: string;
}

/** An image request as the model writes it. */
export interface ImageParams {
	subject: string;
	action?: string;
	scene?: string;
	composition?: string;
	lighting?: string;
	style?: string;
	text?: string;
	changes?: string[];
	aspect_ratio?: string;
	image_size?: string;
	background?: ImageGenerationRequest["background"];
	quality?: ImageGenerationRequest["quality"];
	images?: ImageInput[];
	model?: string;
	output_path?: string;
	count?: number;
	output_format?: string;
	call_id?: string;
}

/** What an image request made. */
export interface ImageDetails {
	provider: string;
	model: string;
	imageCount: number;
	imagePaths: string[];
	files: Array<MediaFile & { quality?: string }>;
	failures: Array<{ model: string; reason: string }>;
	responseText?: string;
	usage?: ImageGenerationResult["usage"];
	adjustments?: string[];
}

/** An image request's tool content and structured details. */
export interface ImageOutcome {
	content: { type: "text"; text: string }[];
	details: ImageDetails;
}

/** Assemble the final prompt text from a structured image request. */
export function assemblePrompt(params: ImageParams): string {
	const subject = [params.subject];
	if (params.action) subject.push(params.action);
	if (params.scene) subject.push(params.scene);
	const parts = [subject.join(", ")];
	if (params.composition) parts.push(params.composition);
	if (params.lighting) parts.push(params.lighting);
	if (params.style) parts.push(params.style);
	let result = `${parts.map(part => part.replace(/[.!,;:]+$/, "")).join(". ")}.`;
	if (params.text) result += `\n\nText: ${params.text}`;
	if (params.changes?.length) result += `\n\nChanges:\n${params.changes.map(change => `- ${change}`).join("\n")}`;
	return result;
}

async function loadImageFromPath(imagePath: string, cwd: string): Promise<{ data: string; mimeType: string }> {
	const resolved = await resolveReadPath(imagePath, cwd);
	try {
		const stat = await fs.stat(resolved);
		const kind = specialFileKind(stat);
		if (kind) throw new Error(`Cannot load '${imagePath}': it is a ${kind}, not a regular file or directory.`);
		if (stat.size > MAX_IMAGE_SIZE) throw new Error(`Image file too large: ${imagePath}`);
		const buffer = await Bun.file(resolved).bytes();
		if (buffer.length > MAX_IMAGE_SIZE) throw new Error(`Image file too large: ${imagePath}`);
		const mimeType = parseImageMetadata(buffer)?.mimeType;
		if (!mimeType) throw new Error(`Unsupported image type: ${imagePath}`);
		return { data: buffer.toBase64(), mimeType };
	} catch (error) {
		if (isEnoent(error)) throw new Error(`Image file not found: ${imagePath}`);
		throw error;
	}
}

async function fetchImageFromUrl(
	imageUrl: string,
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
): Promise<{ data: string; mimeType: string }> {
	const response = await fetchImpl(imageUrl, { signal });
	if (!response.ok) throw new Error(`Could not fetch image ${imageUrl}: HTTP ${response.status}`);
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > MAX_IMAGE_SIZE) throw new Error(`Image URL too large: ${imageUrl}`);
	const buffer = Buffer.from(await response.arrayBuffer());
	if (buffer.length > MAX_IMAGE_SIZE) throw new Error(`Image URL too large: ${imageUrl}`);
	const mimeType = parseImageMetadata(buffer)?.mimeType;
	if (!mimeType) throw new Error(`Unsupported image type: ${imageUrl}`);
	return { data: buffer.toBase64(), mimeType };
}

async function resolveInputImage(
	input: ImageInput,
	cwd: string,
	fetchImpl: FetchImpl,
	signal: AbortSignal | undefined,
): Promise<{ data: string; mimeType: string }> {
	const remote = input.url ?? (input.path && /^https?:\/\//i.test(input.path) ? input.path : undefined);
	if (remote) return fetchImageFromUrl(remote, fetchImpl, signal);
	if (input.path) return loadImageFromPath(input.path, cwd);
	if (!input.data) throw new Error("images entries must include either path or data.");
	const raw = input.data.trim();
	const dataUrl = raw.match(/^data:([^;]+);base64,(.+)$/);
	const data = dataUrl ? (dataUrl[2] ?? "") : raw;
	const mimeType = dataUrl?.[1] ?? input.mime_type;
	if (!mimeType) throw new Error("mime_type is required when providing raw base64 data.");
	if (!data) throw new Error("Image data is empty.");
	return { data, mimeType };
}

/**
 * Chat model that relays a hosted Responses image model's `image_generation`
 * call: the session model when it can carry the tool on the same provider,
 * otherwise the cheapest available carrier there.
 */
function resolveHostedImageCarrier(
	modelRegistry: ModelRegistry,
	selectedModel: Model,
	activeModel: Model | undefined,
): Model | undefined {
	if (selectedModel.hostedImage) return selectedModel;
	if (activeModel?.provider === selectedModel.provider && activeModel.hostedImage) return activeModel;
	let carrier: Model | undefined;
	let carrierInput = Infinity;
	for (const model of modelRegistry.getAvailable()) {
		if (model.provider !== selectedModel.provider || !model.hostedImage) continue;
		const input = getEffectiveTokenCost(model.cost).input;
		if (!carrier || input < carrierInput) {
			carrier = model;
			carrierInput = input;
		}
	}
	return carrier;
}

/** A configured chain owns all fallback decisions. Only automatic selection prefers the session provider. */
function defaultImageCandidates(
	config: Settings,
	sessionModel: Model | undefined,
	pool: Model[],
): RoleChainCandidate[] {
	const chain = resolveRoleChain("image", config, pool);
	if (!sessionModel || Object.hasOwn(config.getModelRoles(), "image") || cfgRetryFallbackChains.get(config).image)
		return chain;
	const swap = resolveConfiguredModelTarget(sessionModel.imageModel, sessionModel, pool);
	const ordered: RoleChainCandidate[] = [];
	if (swap) ordered.push({ model: swap, explicit: false });
	if (sessionModel.hostedImage) ordered.push({ model: sessionModel, explicit: false });
	if (!ordered.length) return chain;
	for (const candidate of chain) {
		const { provider, id } = candidate.model;
		if (swap?.provider === provider && swap.id === id) continue;
		if (sessionModel.hostedImage && sessionModel.provider === provider && sessionModel.id === id) continue;
		ordered.push(candidate);
	}
	return ordered;
}

/**
 * Whether an image request can be served now, from the candidates one would try: `default` when a request
 * without a `model` finds one, `explicit` when only naming a model does, `undefined` when none is usable.
 */
export function imageAvailability(
	settingsInstance: Settings,
	registry: ModelRegistry,
	sessionModel: Model | undefined,
): "default" | "explicit" | undefined {
	const offline = cfgOffline.get(settingsInstance);
	const usable = (model: Model): boolean => {
		if (offline && model.provider !== sessionModel?.provider) return false;
		if (!isImageGenerationApi(model.api)) return false;
		const credentialModel =
			model.api === "openai-responses" || model.api === "openai-codex-responses"
				? resolveHostedImageCarrier(registry, model, sessionModel)
				: model;
		return credentialModel !== undefined && registry.hasConfiguredAuth(credentialModel);
	};
	const pool = roleCandidatePool("image", settingsInstance, registry);
	const defaults = defaultImageCandidates(settingsInstance, sessionModel, pool);
	if (defaults.some(({ model }) => usable(model))) return "default";
	return pool.some(usable) ? "explicit" : undefined;
}

/**
 * `image` at the requested `WIDTHxHEIGHT`: providers treat the size as a hint (gpt-image returns its native
 * sizes), so a different one is resampled to what was asked for.
 */
async function atRequestedSize(
	image: GeneratedImage,
	requested: string | undefined,
): Promise<{ image: GeneratedImage; resampled?: string }> {
	if (!requested) return { image };
	const [width, height] = requested.split("x").map(Number) as [number, number];
	if (!Number.isFinite(width) || !Number.isFinite(height)) return { image };
	const bytes = Buffer.from(image.data, "base64");
	const actual = await new Bun.Image(bytes).metadata();
	if (actual.width === width && actual.height === height) return { image: { ...image, size: requested } };
	const resized = new Bun.Image(bytes).resize(width, height);
	const jpeg = image.mimeType === "image/jpeg";
	const encoded = await (jpeg ? resized.jpeg({ quality: 92 }) : resized.png()).bytes();
	return {
		image: {
			...image,
			data: Buffer.from(encoded).toBase64(),
			mimeType: jpeg ? "image/jpeg" : "image/png",
			size: requested,
		},
		resampled: `${actual.width}x${actual.height} -> ${requested}`,
	};
}

const MIME_EXTENSIONS: Record<string, string> = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif": ".gif",
};
const FORMAT_MIME_TYPES: Record<string, string> = {
	png: "image/png",
	jpeg: "image/jpeg",
	webp: "image/webp",
};

type RasterFormat = "png" | "jpeg" | "webp";

function normalizeImageFormat(value: string | undefined): RasterFormat | undefined {
	if (!value) return undefined;
	const cleaned = value
		.trim()
		.toLowerCase()
		.replace(/^image\//, "")
		.replace(/^\./, "");
	if (cleaned === "jpg" || cleaned === "jpeg") return "jpeg";
	if (cleaned === "png" || cleaned === "webp") return cleaned;
	return undefined;
}

function outputPathFormat(outputPath: string | undefined): RasterFormat | undefined {
	if (!outputPath || /[\\/]$/.test(outputPath)) return undefined;
	const name = outputPath.split(/[\\/]/).pop() ?? "";
	const extension = name.match(/\.([a-z0-9]+)$/i)?.[1];
	return normalizeImageFormat(extension);
}

async function encodeGeneratedImage(image: GeneratedImage, format: RasterFormat): Promise<GeneratedImage> {
	const target = FORMAT_MIME_TYPES[format]!;
	if (image.mimeType === target) return image;
	const decoder = new Bun.Image(Buffer.from(image.data, "base64"));
	const encoded =
		format === "jpeg"
			? await decoder.jpeg({ quality: 92 }).bytes()
			: format === "webp"
				? await decoder.webp({ quality: 92 }).bytes()
				: await decoder.png().bytes();
	return { ...image, data: Buffer.from(encoded).toBase64(), mimeType: target };
}

async function buildToolResult(
	model: Model,
	generated: ImageGenerationResult,
	requestedSize: string | undefined,
	options: {
		outputPath?: string;
		cwd: string;
		outputFormat?: string;
		call?: string;
		failures: ImageDetails["failures"];
	},
): Promise<ImageOutcome> {
	// Hosted backends may run a different model than the selected catalog entry; report what actually ran.
	const ranModel = generated.model ?? model.id;
	const format = normalizeImageFormat(options.outputFormat) ?? outputPathFormat(options.outputPath);
	const sizedImages = await Promise.all(generated.images.map(image => atRequestedSize(image, requestedSize)));
	const adjustments = sizedImages.filter(entry => entry.resampled).map(entry => `size: resampled ${entry.resampled}`);
	const result = {
		...generated,
		images: await Promise.all(
			sizedImages.map(async ({ image }) => (format ? encodeGeneratedImage(image, format) : image)),
		),
	};
	const destination = await mediaDestination(options.outputPath, options.cwd, options.call ?? "image");
	const stem = options.outputPath ? "image" : `image-${crypto.randomUUID()}`;
	const files: ImageDetails["files"] = [];
	for (const [index, image] of result.images.entries()) {
		const bytes = Buffer.from(image.data, "base64");
		const metadata = parseImageMetadata(bytes);
		const contentType = metadata?.mimeType ?? image.mimeType;
		const file = await destination(stem, index, MIME_EXTENSIONS[contentType] ?? ".png");
		await fs.mkdir(path.dirname(file), { recursive: true });
		await Bun.write(file, bytes);
		files.push({
			path: file,
			size: bytes.length,
			contentType,
			field: `images[${index}]`,
			width: metadata?.width,
			height: metadata?.height,
			quality: image.quality,
		});
	}
	const modelLine =
		ranModel === model.id ? `Model: ${ranModel}` : `Model: ${ranModel} (catalog entry ${model.provider}/${model.id})`;
	const lines = [`Provider: ${model.provider}`, modelLine, `Generated ${files.length} image(s):`];
	for (const [index, file] of files.entries()) {
		const size = file.width && file.height ? `${file.width}x${file.height}` : result.images[index]?.size;
		lines.push(`  ${file.path} (${size ?? "size unreported"}, quality ${file.quality ?? "unreported"})`);
	}
	if (options.failures.length) {
		const reasons = options.failures.map(failure => `${failure.model} failed: ${failure.reason}`);
		lines.push(`Completed by ${model.provider}/${model.id} after ${reasons.join("; ")}`);
	}
	if (result.text) lines.push("", result.text.trim());
	return {
		content: [{ type: "text", text: lines.join("\n") }],
		details: {
			provider: model.provider,
			model: ranModel,
			imageCount: result.images.length,
			imagePaths: files.map(file => file.path),
			files,
			failures: options.failures,
			responseText: result.text,
			usage: result.usage,
			...(adjustments.length > 0 && { adjustments }),
		},
	};
}

/** `model` with headers resolved through the registry at request time. */
function withRegistryHeaders(model: Model, registry: ModelRegistry): Model {
	return { ...model, resolveHeaders: (signal?: AbortSignal) => registry.resolveModelHeaders(model, signal) };
}

/** Generate or edit an image with the named model, or the first of the default candidates that delivers. */
export function generateImageMedia(
	params: ImageParams,
	ctx: MediaContext,
	signal: AbortSignal | undefined,
): Promise<ImageOutcome> {
	return untilAborted(signal, async () => {
		const sessionId = ctx.sessionManager.getSessionId();
		const effectiveSettings = ctx.settings ?? settings;
		const registry = ctx.modelRegistry;
		const pool = roleCandidatePool("image", effectiveSettings, registry);
		let candidates: RoleChainCandidate[];
		if (params.model) {
			const selected = resolveModelRoleValue(params.model, pool, { settings: effectiveSettings }).model;
			if (!selected) throw new Error(`Image model selector did not match an available image model: ${params.model}`);
			candidates = [{ model: selected, explicit: true }];
		} else {
			candidates = defaultImageCandidates(effectiveSettings, ctx.model, pool);
		}

		const failures: ImageDetails["failures"] = [];
		const errors: Error[] = [];
		const offline = cfgOffline.get(effectiveSettings);
		const activeProvider = ctx.model?.provider;
		const count = params.count ?? 1;
		if (!Number.isInteger(count) || count < 1 || count > 4)
			throw new ToolError("Image count must be between 1 and 4");
		if (
			params.background === "transparent" &&
			(normalizeImageFormat(params.output_format) ?? outputPathFormat(params.output_path)) === "jpeg"
		)
			throw new ToolError("Transparent images require PNG or WebP output.");
		const request: ImageGenerationRequest = {
			prompt: assemblePrompt(params),
			aspectRatio: params.aspect_ratio,
			imageSize: params.image_size,
			background: params.background ?? "auto",
			quality: params.quality ?? "high",
			count,
		};
		for (const { model, replaces } of candidates) {
			if (replaces) failures.push({ model: replaces, reason: "Configured model unavailable" });
			const label = `${model.provider}/${model.id}`;
			if (offline && (!activeProvider || model.provider !== activeProvider)) {
				failures.push({ model: label, reason: "Offline provider restriction" });
				continue;
			}
			const requestSignal = ptree.combineSignals(signal, IMAGE_TIMEOUT);
			const hosted = model.api === "openai-responses" || model.api === "openai-codex-responses";
			const carrier = hosted ? resolveHostedImageCarrier(registry, model, ctx.model) : undefined;
			if (hosted && !carrier) {
				failures.push({ model: label, reason: "Hosted chat carrier unavailable" });
				continue;
			}
			if (!isImageGenerationApi(model.api)) {
				failures.push({ model: label, reason: `Unsupported image API: ${model.api}` });
				continue;
			}
			if (request.background === "transparent" && !hosted && model.api !== "openai-images") {
				failures.push({ model: label, reason: `Image API ${model.api} cannot guarantee transparent backgrounds` });
				continue;
			}
			if (!request.inputImages) {
				request.inputImages = [];
				for (const input of params.images ?? []) {
					request.inputImages.push(
						await resolveInputImage(input, ctx.sessionManager.getCwd(), ctx.fetch ?? fetch, requestSignal),
					);
				}
			}
			// The tool result's `details.usage` is display-only: session totals never sum it, so the request is
			// journaled here. Usage only: the result already names the images. The context types its manager
			// read-only; the session manager behind it journals, a worker child's snapshot view is skipped.
			const journal = journalCompletion(ctx.sessionManager, {
				purpose: "image-gen",
				role: "image",
				usageOnly: true,
			});
			try {
				if (!isAuthenticated(await registry.getApiKey(carrier ?? model, sessionId, { signal: requestSignal }))) {
					failures.push({ model: label, reason: "Credentials unavailable" });
					continue;
				}
				const started = performance.now();
				const result = await generateImage(withRegistryHeaders(model, registry), request, {
					apiKey: registry.resolver(carrier ?? model, sessionId),
					fetch: ctx.fetch ?? fetch,
					signal: requestSignal,
					carrier: carrier && withRegistryHeaders(carrier, registry),
					sessionId,
				});
				journal?.({
					role: "assistant",
					content: [],
					api: model.api,
					provider: model.provider,
					model: result.model ?? model.id,
					usage: result.usage,
					stopReason: "stop",
					timestamp: Date.now(),
					duration: Math.round(performance.now() - started),
				});
				if (!result.images.length)
					throw new ProviderResponseError(`${label} returned no image.${result.text ? ` ${result.text}` : ""}`);
				if (result.images.length !== count)
					throw new ProviderResponseError(`Expected ${count} image(s); received ${result.images.length}`);
				return buildToolResult(model, result, params.image_size, {
					outputPath: params.output_path,
					cwd: ctx.sessionManager.getCwd(),
					outputFormat: params.output_format,
					call: params.call_id,
					failures,
				});
			} catch (error) {
				// An unsettled job is billed: another candidate would pay for the image twice.
				if (error instanceof MediaJobUnsettledError) throw withJobFollowUp(error);
				if (error instanceof ProviderResponseError && error.kind === "content-blocked") throw error;
				if (
					requestSignal?.aborted ||
					!(
						error instanceof ProviderHttpError ||
						error instanceof ProviderResponseError ||
						error instanceof OAuthError ||
						error instanceof ValidationError
					)
				)
					throw error;
				errors.push(error);
				const reason = truncate(error.message.replace(/\s+/g, " ").trim(), MAX_FAILURE_REASON_CHARS);
				failures.push({ model: label, reason });
			}
		}

		const reasons = failures.map(({ model, reason }) =>
			reason.startsWith(`${model} `) ? reason : `${model}: ${reason}`,
		);
		throw new AggregateError(errors, `Image generation exhausted the resolved image chain. ${reasons.join("; ")}`);
	});
}

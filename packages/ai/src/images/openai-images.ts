import { imageGenerationPolicy, type ImageGeometry } from "@oh-my-pi/pi-catalog/compat/image-generation";
import type { Model } from "@oh-my-pi/pi-catalog/types";
import * as AIError from "../error";
import { resolveXaiBaseUrl } from "../providers/xai-base-url";
import {
	decodeImageResponse,
	imageBaseUrl,
	postJson,
	postMultipart,
	resolveOpenAIImageSize,
	toDataUrl,
	validateImageInput,
} from "./shared";
import type { ImageGenerationOptions, ImageGenerationRequest, ImageGenerationResult } from "./types";

/** Aspect ratios of the non-square sizes; a square reply would be stretched to them. */
const SIZE_ASPECT_RATIOS: Record<string, string> = { "1536x1024": "3:2", "1024x1536": "2:3" };

export function resolveXAIResolution(imageSize?: string): "1k" | "2k" {
	return !imageSize || imageSize === "1024x1024" ? "1k" : "2k";
}

function geometry(mode: ImageGeometry, request: ImageGenerationRequest) {
	switch (mode) {
		case "explicit":
			// Stencil rejects controls the selected fal model doesn't support.
			return {
				...(request.aspectRatio !== undefined && { aspect_ratio: request.aspectRatio }),
				...(request.imageSize !== undefined && { size: request.imageSize }),
			};
		case "resolution":
			return {
				aspect_ratio: request.aspectRatio ?? SIZE_ASPECT_RATIOS[request.imageSize ?? ""] ?? "1:1",
				resolution: resolveXAIResolution(request.imageSize),
			};
		case "size": {
			const size = resolveOpenAIImageSize(request.aspectRatio, request.imageSize);
			return size ? { size } : {};
		}
	}
}

export async function generateOpenAIImage(
	model: Model,
	request: ImageGenerationRequest,
	options: ImageGenerationOptions,
): Promise<ImageGenerationResult> {
	const fetchImpl = options.fetch ?? fetch;
	const policy = imageGenerationPolicy(model);
	if (request.background === "transparent" && !policy.supportsBackground)
		throw new AIError.ValidationError(
			`Image model ${model.provider}/${model.id} does not support transparent backgrounds`,
		);
	const inputImages = request.inputImages ?? [];
	if (policy.maxReferences !== undefined && inputImages.length > policy.maxReferences) {
		throw new AIError.ValidationError(
			`${model.provider} image edits accept up to ${policy.maxReferences} reference images; got ${inputImages.length}`,
		);
	}
	const baseUrl = imageBaseUrl(model);
	const endpoint = (route: string) =>
		policy.editEncoding === "xai"
			? (bearer: string) => `${resolveXaiBaseUrl(model.provider, baseUrl, bearer) ?? baseUrl}${route}`
			: `${baseUrl}${route}`;
	const quality = request.quality ? policy.quality[request.quality] : policy.defaultQuality;
	const extraBody = (model as Model<"openai-images">).compat?.extraBody;
	const body: Record<string, unknown> = {
		model: model.requestModelId ?? model.id,
		prompt: request.prompt,
		...(policy.responseFormat ? { response_format: "b64_json" } : {}),
		...geometry(policy.geometry, request),
		...(policy.supportsBackground ? { background: request.background ?? "auto" } : {}),
		...(quality ? { quality } : {}),
		...(policy.outputFormat ? { output_format: policy.outputFormat } : {}),
		...extraBody,
	};
	if (extraBody) {
		// The batch dispatcher sends one image per request. On edits, only the uploaded
		// references may fill any of the fields a compatible endpoint treats as input.
		delete body.n;
		if (inputImages.length > 0) {
			delete body.image;
			delete body["image[]"];
			delete body.images;
			delete body.input_references;
		}
	}
	let response: unknown;
	if (inputImages.length && policy.editEncoding === "multipart") {
		const form = new FormData();
		// Multipart carries scalars only.
		const imageField = inputImages.length === 1 ? "image" : "image[]";
		for (const [key, value] of Object.entries(body)) {
			if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
				form.set(key, String(value));
		}
		for (const image of inputImages) {
			validateImageInput(image);
			form.append(imageField, new File([Buffer.from(image.data, "base64")], "image", { type: image.mimeType }));
		}
		response = await postMultipart({
			model,
			url: endpoint("/images/edits"),
			body: form,
			apiKey: options.apiKey,
			fetch: fetchImpl,
			signal: options.signal,
		});
	} else {
		const references = inputImages.map(image => ({ image_url: toDataUrl(image) }));
		const edit =
			policy.editEncoding === "xai"
				? references.length === 1
					? { image: { type: "image_url", url: references[0]!.image_url } }
					: { images: references.map(image => ({ type: "image_url", url: image.image_url })) }
				: { images: references };
		response = await postJson({
			model,
			url: endpoint(inputImages.length ? "/images/edits" : "/images/generations"),
			body: { ...body, ...(inputImages.length ? edit : {}) },
			apiKey: options.apiKey,
			fetch: fetchImpl,
			signal: options.signal,
			sessionId: options.sessionId,
		});
	}
	return decodeImageResponse(response, fetchImpl, options.signal);
}

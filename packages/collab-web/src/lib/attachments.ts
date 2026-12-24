/** Images attached to a prompt: read from files, and shrunk when a frame could not carry them. */
import type { ImageContent } from "@oh-my-pi/pi-wire";

export const MAX_ATTACHMENTS = 8;
/** The relay closes a connection whose frame exceeds 16 MiB; base64 and the seal need headroom. */
const MAX_TOTAL_BASE64 = 10 * 1024 * 1024;
const RESIZE_ABOVE_BYTES = 1024 * 1024;
const MAX_EDGE_PX = 2048;
/** Formats every vision provider takes; anything else the browser can decode is converted. */
const PASS_THROUGH: Record<string, true> = {
	"image/png": true,
	"image/jpeg": true,
	"image/webp": true,
	"image/gif": true,
};

async function toBase64(blob: Blob): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	const reader = new FileReader();
	reader.onload = () => {
		const url = String(reader.result);
		resolve(url.slice(url.indexOf(",") + 1));
	};
	reader.onerror = () => reject(reader.error ?? new Error("could not read the image"));
	reader.readAsDataURL(blob);
	return promise;
}

async function shrink(file: Blob): Promise<Blob> {
	const bitmap = await createImageBitmap(file);
	try {
		const scale = Math.min(1, MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(bitmap.width * scale));
		canvas.height = Math.max(1, Math.round(bitmap.height * scale));
		const context = canvas.getContext("2d");
		if (!context) throw new Error("this browser cannot resize images");
		// JPEG has no alpha; transparent screenshots would otherwise turn black.
		context.fillStyle = "white";
		context.fillRect(0, 0, canvas.width, canvas.height);
		context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		const { promise, resolve, reject } = Promise.withResolvers<Blob>();
		canvas.toBlob(
			blob => (blob ? resolve(blob) : reject(new Error("could not encode the image"))),
			"image/jpeg",
			0.88,
		);
		return await promise;
	} finally {
		bitmap.close();
	}
}

/**
 * Add image files to `current`, within the count and size one prompt frame can carry.
 * @throws Error naming the first file that does not fit or cannot be read.
 */
export async function attachImages(
	current: readonly ImageContent[],
	files: readonly File[],
): Promise<readonly ImageContent[]> {
	const images = [...current];
	let total = 0;
	for (const image of images) total += image.data.length;
	for (const file of files) {
		if (images.length >= MAX_ATTACHMENTS) throw new Error(`At most ${MAX_ATTACHMENTS} images per message.`);
		let blob: Blob = file;
		if (!PASS_THROUGH[file.type] || file.size > RESIZE_ABOVE_BYTES) {
			try {
				blob = await shrink(file);
			} catch {
				throw new Error(`${file.name || "Image"} cannot be decoded by this browser.`);
			}
		}
		const data = await toBase64(blob);
		total += data.length;
		if (total > MAX_TOTAL_BASE64) throw new Error("These images are too large to send together.");
		images.push({ type: "image", data, mimeType: blob.type });
	}
	return images;
}

/** Image files of a paste or drop. */
export function imageFiles(transfer: DataTransfer | null): File[] {
	return transfer ? [...transfer.files].filter(file => file.type.startsWith("image/")) : [];
}

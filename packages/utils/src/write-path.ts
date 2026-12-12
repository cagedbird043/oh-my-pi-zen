import * as fs from "node:fs";
import * as path from "node:path";
import { isEnoent } from "./fs-error";

// A dangling chain can turn cyclic after the first realpath. Match Linux MAXSYMLINKS.
const MAX_SYMLINK_HOPS = 40;

// Windows collapses dot segments lexically before following links. POSIX walks
// them physically, and a backslash is an ordinary filename character there.
function physicalTargetSegments(target: string, pathApi: typeof path = path): string[] {
	const windows = pathApi.sep === "\\";
	const separator = windows ? /[\\/]+/ : /\/+/;
	const spelled = windows ? pathApi.normalize(target) : target;
	const body = pathApi.isAbsolute(spelled) ? spelled.slice(pathApi.parse(spelled).root.length) : spelled;
	return body.split(separator);
}

/** @internal Exercise drive roots, UNC paths and POSIX segments on any host. */
export const __physicalTargetSegmentsForTesting = physicalTargetSegments;

async function resolveLinkTarget(link: string, target: string): Promise<string> {
	let current = path.isAbsolute(target) ? path.parse(target).root : await fs.promises.realpath(path.dirname(link));
	let missing = false;
	for (const segment of physicalTargetSegments(target)) {
		if (segment === "" || segment === "." || segment === "..") {
			// A trailing slash, `/.` or `/..` requires a traversable directory.
			// Even an existing component may have changed since realpath. Never
			// pop a missing name and overwrite an unrelated lexical sibling.
			let directory = false;
			if (!missing) {
				try {
					directory = (await fs.promises.stat(current)).isDirectory();
				} catch (error) {
					if (!isEnoent(error)) throw error;
				}
			}
			if (!directory) {
				throw Object.assign(new Error(`ENOTDIR: ${link} requires a directory at ${current}`), { code: "ENOTDIR" });
			}
			if (segment === "..") current = path.dirname(current);
			continue;
		}
		current = path.join(current, segment);
		if (missing) continue;
		try {
			current = await fs.promises.realpath(current);
		} catch (error) {
			if (!isEnoent(error)) throw error;
			missing = true;
		}
	}
	return current;
}

/** Resolve a user-managed link before locking or staging a sibling for atomic replacement. */
export async function resolveWritePath(filePath: string): Promise<string> {
	try {
		return await fs.promises.realpath(filePath);
	} catch (error) {
		if (!isEnoent(error)) throw error;
	}

	// realpath can't distinguish a missing file from a dangling chain. Follow
	// each remaining link so creating the final file preserves every alias.
	let current = filePath;
	for (let hops = 0; ; hops++) {
		let target: string;
		try {
			if (!(await fs.promises.lstat(current)).isSymbolicLink()) return path.resolve(current);
			if (hops >= MAX_SYMLINK_HOPS) {
				throw Object.assign(new Error(`ELOOP: too many symbolic links for ${filePath}`), { code: "ELOOP" });
			}
			target = await fs.promises.readlink(current);
		} catch (error) {
			// A link may have vanished since lstat. Never fall back to the chain head.
			if (isEnoent(error)) return path.resolve(current);
			throw error;
		}
		current = await resolveLinkTarget(current, target);
	}
}

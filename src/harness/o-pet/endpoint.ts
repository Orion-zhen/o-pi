import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export function resolveOPetEndpoint(): string {
	return process.env.O_PET_ENDPOINT || defaultOPetEndpoint();
}

function defaultOPetEndpoint(): string {
	if (process.platform === "win32") {
		const { USERNAME, USERPROFILE } = process.env;
		if (!USERNAME || !USERPROFILE) throw new Error("o-pet requires USERNAME and USERPROFILE on Windows.");
		const identity = createHash("sha256")
			.update(`${USERNAME}\0${USERPROFILE}`)
			.digest("hex")
			.slice(0, 16);
		return `\\\\.\\pipe\\o-pet-${identity}`;
	}
	if (process.platform === "linux") {
		const runtimeDirectory = process.env.XDG_RUNTIME_DIR;
		if (!runtimeDirectory) {
			throw new Error("o-pet requires XDG_RUNTIME_DIR on Linux.");
		}
		return path.join(runtimeDirectory, "o-pet.sock");
	}
	if (process.platform === "darwin") {
		return path.join(os.tmpdir(), `o-pet-${unixUserId()}`, "o-pet.sock");
	}
	throw new Error(`o-pet does not support ${process.platform}.`);
}

export async function checkOPetEndpointDirectory(endpoint: string): Promise<void> {
	if (process.platform === "win32") return;
	const details = await stat(path.dirname(endpoint));
	if (details.uid !== unixUserId()) {
		throw new Error("o-pet endpoint directory is owned by another user.");
	}
	if ((details.mode & 0o077) !== 0) {
		throw new Error("o-pet endpoint directory must only be accessible by the current user.");
	}
}

function unixUserId(): number {
	const getuid = process.getuid;
	if (getuid === undefined) throw new Error("o-pet requires process.getuid on Unix.");
	return getuid();
}

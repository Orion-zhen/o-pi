import type { RemoteTarget } from "../../workspace/remote/connections/target.ts";

export class RemoteConnectionError extends Error {}

export async function connectWorkspace(target: RemoteTarget, signal: AbortSignal) {
	try {
		const { openRemoteWorkspace } = await import("../../workspace/remote/workspace.ts");
		return await openRemoteWorkspace(target, signal);
	}
	catch (error) {
		signal.throwIfAborted();
		throw new RemoteConnectionError(error instanceof Error ? error.message : String(error), { cause: error });
	}
}

import type { NativeFileSystem } from "../../../src/harness/filesystem/contracts/native.ts";
import { overrideNativeFileSystem } from "./fixtures.ts";

interface NativeOverrides {
	readonly tracker?: { opened: number; closed: number };
	readonly beforeOpen?: (path: string) => Promise<void>;
	readonly afterFirstRead?: () => Promise<void>;
}

export function wrapNative(base: NativeFileSystem, overrides: NativeOverrides): NativeFileSystem {
	return overrideNativeFileSystem({
		async open(pathname, options) {
			await overrides.beforeOpen?.(pathname);
			const handle = await base.open(pathname, options);
			if (overrides.tracker) overrides.tracker.opened += 1;
			return {
				metadata: handle.metadata,
				async read(buffer, offset, length, position, options) {
					const count = await handle.read(buffer, offset, length, position, options);
					if (position === 0 && count > 0) await overrides.afterFirstRead?.();
					return count;
				},
				async close() {
					if (overrides.tracker) overrides.tracker.closed += 1;
					await handle.close();
				},
			};
		},
	}, base);
}

declare module "proper-lockfile" {
	interface LockOptions { realpath?: boolean; lockfilePath?: string; stale?: number; retries?: number | { retries: number; factor: number; minTimeout: number; maxTimeout: number }; onCompromised?(error: Error): void }
	export function lockSync(path: string, options: LockOptions): () => void;
	export function lock(path: string, options: LockOptions): Promise<() => Promise<void>>;
}

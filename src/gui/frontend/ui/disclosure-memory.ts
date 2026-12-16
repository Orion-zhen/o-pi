import { createContext, useCallback, useContext, useSyncExternalStore } from "react";

export class DisclosureMemory {
	private values = new Map<string, boolean | null>();
	private listeners = new Map<string, Set<() => void>>();
	get(key: string) { return this.values.get(key); }
	subscribe(key: string, initial: boolean | null, listener: () => void) {
		if (!this.values.has(key)) this.values.set(key, initial);
		const listeners = this.listeners.get(key) ?? new Set<() => void>();
		listeners.add(listener);
		this.listeners.set(key, listeners);
		return () => {
			if (listeners.delete(listener) && !listeners.size) this.listeners.delete(key);
		};
	}
	set(key: string, value: boolean | null) {
		if (this.values.get(key) === value) return;
		this.values.set(key, value);
		this.listeners.get(key)?.forEach(listener => listener());
	}
}
export const DisclosureMemoryContext = createContext<DisclosureMemory | undefined>(undefined);

export function useDisclosureMemory(key: string, initial: boolean): readonly [boolean, (next: boolean) => void];
export function useDisclosureMemory(key: string, initial: null): readonly [boolean | null, (next: boolean) => void];
export function useDisclosureMemory(key: string, initial: boolean | null) {
	const memory = useContext(DisclosureMemoryContext);
	if (!memory) throw new Error("折叠状态缺少会话上下文。");
	const subscribe = useCallback((listener: () => void) => memory.subscribe(key, initial, listener), [memory, key, initial]);
	const read = useCallback(() => {
		const saved = memory.get(key);
		return saved === undefined ? initial : saved;
	}, [memory, key, initial]);
	const value = useSyncExternalStore(subscribe, read);
	const change = useCallback((next: boolean) => memory.set(key, next), [memory, key]);
	return [value, change] as const;
}

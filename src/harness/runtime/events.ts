import { EventEmitter } from "node:events";

export function createSessionEvents() {
	const emitter = new EventEmitter();
	return { emit: (name: string, value: unknown) => { emitter.emit(name, value); }, on(name: string, handler: (value: unknown) => void) {
		emitter.on(name, handler);
		return () => { emitter.off(name, handler); };
	} };
}

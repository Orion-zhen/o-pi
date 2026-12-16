export function moveItem<T>(items: readonly T[], index: number, target: number): T[] {
	const next = [...items];
	next.splice(target, 0, ...next.splice(index, 1));
	return next;
}

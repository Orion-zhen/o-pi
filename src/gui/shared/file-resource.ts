export function fileResourceUrl({ clientId, token }: { clientId: string; token: string }): string {
	return `/api/file?client=${clientId}&token=${token}`;
}

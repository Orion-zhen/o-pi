export async function waitForBuilds(tasks: Promise<unknown>[]) {
	for (const result of await Promise.allSettled(tasks)) {
		if (result.status === "rejected") throw result.reason;
	}
}

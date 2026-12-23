import type { AssistantMessage } from "@earendil-works/pi-ai";

export function replyMetrics(messages: AssistantMessage[]) {
	let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0;
	let costFromProvider = messages.length > 0;
	for (const { usage } of messages) {
		input += usage.input;
		output += usage.output;
		cacheRead += usage.cacheRead;
		cacheWrite += usage.cacheWrite;
		cost += usage.cost.total;
		costFromProvider &&= usage.cost.totalFromProvider === true;
	}
	return { input, output, cacheRead, cacheWrite, cost, costFromProvider };
}

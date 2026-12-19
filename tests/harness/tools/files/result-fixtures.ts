import { expect } from "vitest";

import {
	isFailed,
	type FailedResult,
	type ToolOutcome,
} from "../../../../src/harness/tools/files/shared/result.ts";

export function expectSuccess<T>(result: ToolOutcome<T>): T {
	if (isFailed(result)) throw new Error(`${result.error.code}: ${result.error.message}`);
	return result;
}

type ErrorBody = FailedResult["error"];
export function expectFailure<T, C extends ErrorBody["code"]>(result: ToolOutcome<T>, code: C): FailedResult & { error: { code: C } };
export function expectFailure<T>(result: ToolOutcome<T>, expected: Partial<ErrorBody>): FailedResult;
export function expectFailure<T>(
	result: ToolOutcome<T>,
	expected: ErrorBody["code"] | Partial<ErrorBody>,
): FailedResult {
	const error = typeof expected === "string" ? { code: expected } : expected;
	expect(result).toMatchObject({ status: "failed", error });
	if (!isFailed(result)) throw new Error("Expected file tool failure.");
	return result;
}

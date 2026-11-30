import { Check } from "typebox/value";
import { readResultSchema, type ReadFileSuccess } from "./types.ts";

export function isReadFileSuccess(value: unknown): value is ReadFileSuccess {
	return Check(readResultSchema, value);
}

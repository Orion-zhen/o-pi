import { createContext, useContext } from "react";
import type { ClientQuery, Query } from "../../../harness/runtime/presentation/protocol/queries.ts";

export type PayloadQuery = Extract<ClientQuery, { query: "image" | "toolOutput" }>;
export const PayloadQueryContext = createContext<Query<PayloadQuery> | undefined>(undefined);

export function usePayloadQuery() {
	const query = useContext(PayloadQueryContext);
	if (!query) throw new Error("缺少会话载荷查询上下文。");
	return query;
}

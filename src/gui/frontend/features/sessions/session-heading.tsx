import { useContext, useState } from "react";
import type { Send } from "@/connection/connection.ts";
import type { ClientAction } from "../../../../harness/runtime/presentation/protocol/actions.ts";
import type { SessionSnapshot } from "../../../../harness/runtime/presentation/protocol/state.ts";
import { NotificationErrorContext } from "@/ui/notifications.tsx";
import { Hint } from "@/ui/tooltip.tsx";
import { SessionNameInput } from "./session-name-input.tsx";
import { SessionTitle } from "./session-title.tsx";

export function SessionHeading({ name, titleGeneration, send }: Pick<SessionSnapshot, "name" | "titleGeneration"> & { send: Send<Extract<ClientAction, { action: "rename" }>> }) {
	const notifyError = useContext(NotificationErrorContext);
	const [editing, setEditing] = useState(false);
	return <div className="session-heading">
		{editing ? <SessionNameInput name={name} finish={(value) => {
			setEditing(false);
			if (value !== name) void send({ action: "rename", name: value }).catch(notifyError);
		}} /> : <Hint content="重命名"><button type="button" className="session-name" onClick={() => setEditing(true)}>
			<SessionTitle title={name} state={titleGeneration} />
		</button></Hint>}
	</div>;
}

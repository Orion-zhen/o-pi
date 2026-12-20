import { memo } from "react";
import type { StandaloneMessage } from "../../../../../protocol/messages.ts";
import { messageText } from "../../../../../client/chat/session-tree.ts";
import { copyMenu } from "@/ui/copy-menu.ts";
import { CodeBlock } from "@/ui/content/code-block.tsx";
import { MessageIdentity } from "./message-meta.tsx";
import { MessageFooter } from "./message-footer.tsx";
import { Content } from "./content.tsx";
import { stripAnsi } from "@/ui/content/format.ts";
import { SkillCard } from "./skill-card.tsx";

type BashMessage = Extract<StandaloneMessage, { role: "bashExecution" }>;
type BashProps = Pick<BashMessage, "command" | "output" | "fullOutputPath" | "fullOutputError"> & { truncated?: boolean; entryId?: string | undefined };

export const BashExecution = memo(function BashExecution({ command, output, truncated, fullOutputPath, fullOutputError, entryId }: BashProps) {
	return <article className="message bashExecution" data-entry-id={entryId} onContextMenu={copyMenu(command)}>
		<header><strong>bashExecution</strong></header>
		<CodeBlock label="命令" language="bash" text={command} />
		<CodeBlock label="输出" text={stripAnsi(output)} />
		{truncated && <p>输出已截断{fullOutputPath ? `，完整日志：${fullOutputPath}` : fullOutputError ? `，无法保存完整日志：${fullOutputError}` : ""}</p>}
		<MessageFooter entryId={entryId} />
	</article>;
});

export const Message = memo(function Message({ value, entryId }: { value: StandaloneMessage; entryId: string | undefined }) {
	const role = value.role;
	if (value.role === "bashExecution") return <BashExecution {...value} entryId={entryId} />;
	if (value.role === "custom" && !value.display) return null;
	const onContextMenu = copyMenu(() => messageText(value, "copy"));
	if (value.role === "custom" && value.view === "skill") {
		return <article className="message skill-message" data-entry-id={entryId} onContextMenu={onContextMenu}>
			<SkillCard id={`message:${entryId ?? value.timestamp}`} name={value.details.name} loadedBy={value.details.loadedBy}
				state="completed" preview={value} />
			<MessageFooter entryId={entryId} />
		</article>;
	}
	return (
		<article className={`message ${role}`} data-entry-id={entryId} onContextMenu={onContextMenu}>
			{role === "user" && value.timestamp !== null && <MessageIdentity name="You" timestamp={value.timestamp} />}
			{role !== "user" && <header><strong>{value.role === "custom" ? value.customType : role}</strong></header>}
			{value.role === "user" ? <div className="user-bubble"><Content value={value.content} /></div>
				: value.role === "compactionSummary" || value.role === "branchSummary" ? <Content value={value.summary} />
				: <Content value={value.content} />}
			<MessageFooter entryId={entryId} />
		</article>
	);
});

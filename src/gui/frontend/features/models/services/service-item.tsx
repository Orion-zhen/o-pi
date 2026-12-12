import { editJsonc } from "@/forms/config-text.ts";
import { ChevronRight } from "lucide-react";
import type { ChangeDraft } from "./service-draft.ts";
import type { ConfigObject } from "../../../../../harness/models/config/document.ts";
import type { DraftProvider } from "./model-settings.ts";
import { Button } from "@/ui/button.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { ConfirmAction } from "@/ui/confirm-action.tsx";
import { Reveal } from "@/ui/motion/animated.tsx";
import { ServiceForm } from "./service-form.tsx";
import { ServiceConnectionBadge } from "./service-connection-badge.tsx";
import { useServiceCatalog, type CatalogSession } from "./use-service-catalog.ts";

interface ServiceItemProps {
	id: string;
	config: DraftProvider;
	disabled: boolean;
	open: boolean;
	setOpen: (open: boolean) => void;
	savedConfig: ConfigObject | undefined;
	session: CatalogSession | null;
	changeDraft: ChangeDraft;
}

export function ServiceItem({ id, config, disabled, open, setOpen, savedConfig, session, changeDraft }: ServiceItemProps) {
	const catalog = useServiceCatalog({ id, session, savedConfig, config, disabled });
	const name = config.name || id;
	const address = config.baseUrl && URL.canParse(config.baseUrl) ? new URL(config.baseUrl).host : "";
	const remove = () => changeDraft((current) => editJsonc(current, ["providers", id], undefined));

	return <Reveal><Collapsible open={open} onOpenChange={setOpen} asChild>
		<article className="model-service" aria-label={`模型服务 ${id}`}>
			<div className="service-item-heading">
				<CollapsibleTrigger className="service-summary" aria-label={`编辑服务 ${id}`}>
					<strong className="service-summary-line">{name}{name !== id && <span>{id}</span>}</strong>
					<span className="service-summary-line">
						{address && <><span>{address}</span><span>·</span></>}
						<span>{config.api || "API 未设置"}</span>
					</span>
				</CollapsibleTrigger>
				<ServiceConnectionBadge id={id} connection={catalog.connection} retry={catalog.retry}
					disabled={!catalog.canRetry} />
				<div className="service-item-actions">
					<ConfirmAction label={`删除服务 ${id}`} disabled={disabled} confirm={remove} />
					<CollapsibleTrigger className="disclosure-trigger" asChild>
						<Button variant="ghost" size="icon-sm" aria-label={`${open ? "收起" : "展开"}服务 ${id}`}>
							<ChevronRight className="disclosure-chevron" />
						</Button>
					</CollapsibleTrigger>
				</div>
			</div>
			<CollapsibleContent lazy><ServiceForm id={id} config={config} disabled={disabled}
				catalog={catalog} changeDraft={changeDraft} /></CollapsibleContent>
		</article>
	</Collapsible></Reveal>;
}

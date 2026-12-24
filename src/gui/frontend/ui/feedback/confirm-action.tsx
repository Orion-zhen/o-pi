import { Check, Trash2 } from "lucide";
import { MorphIcon } from "morphicons/react";
import { IconButton } from "../controls/icon-button.tsx";
import { useConfirmation } from "./use-confirmation.ts";

export function ConfirmAction({ label, tooltip = "永久删除", disabled, confirm, tabIndex, allowShortcut = false }: {
	label: string; tooltip?: string; disabled: boolean; confirm: () => void; allowShortcut?: boolean; tabIndex?: number;
}) {
	const confirmation = useConfirmation();
	const armed = confirmation.armed === label;
	return <IconButton {...confirmation.props(label, confirm, allowShortcut)} label={armed ? `确认${label}` : label} tooltip={armed ? "确认删除" : tooltip}
		className="row-action-button" tabIndex={tabIndex} disabled={disabled} data-confirming={armed}>
		<MorphIcon icon={armed ? Check : Trash2} spring="smooth" size="1em" />
	</IconButton>;
}

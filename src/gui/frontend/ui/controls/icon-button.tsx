import type { ComponentProps } from "react";
import { Toolbar } from "radix-ui";
import { Button } from "./button.tsx";
import { Hint } from "../floating/tooltip.tsx";

export function IconButton({ label, tooltip = label, children, ...props }: Omit<ComponentProps<typeof Button>, "title"> & { label: string; tooltip?: string }) {
	return <Hint content={tooltip}>
		<Button type="button" variant="ghost" size="icon" aria-label={label} {...props}>
			{children}
		</Button>
	</Hint>;
}

export function ToolbarIconButton({ disabled, ...props }: ComponentProps<typeof IconButton>) {
	return <Toolbar.Button asChild disabled={disabled}><IconButton {...props} /></Toolbar.Button>;
}

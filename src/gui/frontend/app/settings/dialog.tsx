import { lazy, Suspense, useEffect, useRef, useState, type ComponentProps, type Ref } from "react";
import { AnimatePresence } from "motion/react";
import { useSettingsNavigation } from "./use-navigation.ts";
import { useSettingsCoordinator } from "@/forms/drafts.tsx";
import { PanelDialog } from "@/ui/dialogs/panel-dialog.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/ui/dialogs/dialog.tsx";

const Settings = lazy(() => import("./panel.tsx").then((module) => ({ default: module.Settings })));

type Props = Omit<ComponentProps<typeof Settings>, "coordinator" | "navigation"> & { ref: Ref<HTMLDivElement>; close: () => void; restoreFocus: () => void };

export function SettingsDialog({ ref, close, restoreFocus, ...settings }: Props) {
	const navigation = useSettingsNavigation();
	const confirmationTrigger = useRef<HTMLElement | null>(null);
	const coordinator = useSettingsCoordinator();
	const { dirty } = coordinator;
	const [confirmClose, setConfirmClose] = useState(false);
	useEffect(() => {
		if (!dirty) return;
		const preventClose = (event: BeforeUnloadEvent) => { event.preventDefault(); };
		window.addEventListener("beforeunload", preventClose);
		return () => window.removeEventListener("beforeunload", preventClose);
	}, [dirty]);
	return <>
		<PanelDialog ref={ref} title="设置" back={navigation.back} close={() => dirty ? setConfirmClose(true) : close()} restoreFocus={restoreFocus}>
			<Suspense fallback={<p role="status">正在加载设置…</p>}>
				<Settings {...settings} navigation={navigation} coordinator={coordinator} />
			</Suspense>
		</PanelDialog>
		<AnimatePresence>{confirmClose && <Dialog open onOpenChange={setConfirmClose}>
			<DialogContent onOpenAutoFocus={() => {
				const active = document.activeElement;
				if (active instanceof HTMLElement) confirmationTrigger.current = active;
			}} onCloseAutoFocus={(event) => {
				event.preventDefault();
				confirmationTrigger.current?.focus();
			}}>
				<DialogTitle>放弃未保存的设置？</DialogTitle>
				<DialogDescription>各分类中的未保存修改都会丢失。</DialogDescription>
				<div className="toolbar"><Button variant="outline" onClick={() => setConfirmClose(false)}>继续编辑</Button>
					<Button variant="destructive" onClick={close}>放弃并关闭</Button></div>
			</DialogContent>
		</Dialog>}</AnimatePresence>
	</>;
}

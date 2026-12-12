import {
	Bell, Blocks, Bot, Cpu, Files, FolderCog, Globe, HardDrive, Info, Link2, MessageSquare, Monitor, Palette, Shield, SlidersHorizontal, Wrench,
} from "lucide-react";

export const settingsGroups = [
	{ title: "使用偏好", items: [
		{ id: "appearance", label: "界面外观", icon: Palette },
		{ id: "conversation", label: "对话交互", icon: MessageSquare },
		{ id: "notices", label: "消息通知", icon: Bell },
		{ id: "desktop", label: "桌面应用", icon: Monitor },
	] },
	{ title: "模型配置", items: [
		{ id: "models", label: "模型服务", icon: Cpu },
		{ id: "model", label: "模型偏好", icon: SlidersHorizontal },
		{ id: "agents", label: "子代理", icon: Bot },
	] },
	{ title: "开发环境", items: [
		{ id: "tools", label: "工具调用", icon: Wrench },
		{ id: "files", label: "文件处理", icon: Files },
		{ id: "web", label: "网络访问", icon: Globe },
		{ id: "resources", label: "项目资源", icon: FolderCog },
		{ id: "security", label: "权限审批", icon: Shield },
	] },
	{ title: "系统管理", items: [
		{ id: "connections", label: "服务集成", icon: Blocks },
		{ id: "ssh", label: "SSH 配置", icon: Link2 },
		{ id: "storage", label: "存储管理", icon: HardDrive },
		{ id: "about", label: "关于 opi", icon: Info },
	] },
] as const;

type Category = typeof settingsGroups[number]["items"][number];
export type SettingsCategory = Category["id"];
export const settingsCategories = settingsGroups.flatMap<Category>(({ items }) => items);

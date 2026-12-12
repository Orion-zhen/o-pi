export interface ProjectTemplates {
	discover(cwd: string): string[] | Promise<string[]>;
	dispose?(): Promise<void>;
}

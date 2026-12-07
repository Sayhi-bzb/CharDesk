export type LocalMcpToolContract = Readonly<{
  name: string;
  title?: string;
  description: string;
  readOnly: boolean;
  inputSchema: Readonly<Record<string, unknown>>;
  outputSchema?: Readonly<Record<string, unknown>>;
}>;

export const localToolContracts: readonly LocalMcpToolContract[];

export const tools: readonly (Omit<LocalMcpToolContract, 'readOnly'> & {annotations:{readOnlyHint:boolean}})[];
export const toolNames: Set<string>;

type CanvasPermission = 'inspect' | 'read' | 'search' | 'write';
export const canvasSearchContextPadding: Readonly<{ x: number; y: number }>;
export const canvasReadFormats: readonly ['markdown', 'text', 'image'];
export const canvasReadLevels: readonly ['exact', 'overview', 'projection', 'density'];
export const canvasReadIncludes: readonly ['semantics', 'storedStyle', 'appearance'];
export const canvasScriptRegions: Readonly<Partial<Record<string, readonly ['viewport'] | readonly ['at', 'size']>>>;
export function permissionFor(name: string, input?: {action?: unknown}): CanvasPermission;
export function permissionsFor(name: string, input?: {action?: unknown; context?: unknown}): readonly CanvasPermission[];

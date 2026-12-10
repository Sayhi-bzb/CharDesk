export type LocalMcpToolContract = Readonly<{
  name: string;
  title?: string;
  description: string;
  readOnly: boolean;
  inputSchema: Readonly<Record<string, unknown>>;
  outputSchema?: Readonly<Record<string, unknown>>;
}>;

export const localToolContracts: readonly LocalMcpToolContract[];
export const browserToolContracts: typeof localToolContracts;
export const executionToolContracts: typeof localToolContracts;
export const canvasManageListingSchema: Readonly<Record<string, unknown>>;
export const canvasManageListingOutputSchema: Readonly<Record<string, unknown>>;
export const canvasPersistenceReceipt: Readonly<Record<string, unknown>>;

export const tools: readonly (Omit<LocalMcpToolContract, 'readOnly'> & {annotations:{readOnlyHint:boolean}})[];
export const browserTools: typeof tools;
export const toolNames: Set<string>;
export function supportsBrowserToolCall(name: unknown, input?: unknown): boolean;
export function isCanvasHistoryMutation(input?: {action?: unknown; mode?: unknown}): boolean;

type CanvasPermission = 'inspect' | 'read' | 'search' | 'write';
export const canvasSearchContextPadding: Readonly<{ x: number; y: number }>;
export const canvasReadFormats: readonly ['markdown', 'text', 'image'];
export const canvasWriteFormats: readonly ['text', 'markdown', 'ansi'];
export const canvasReadLevels: readonly ['exact', 'overview'];
export const canvasReadIncludes: readonly ['semantics', 'storedStyle', 'appearance'];
export const canvasReadDefaults: Readonly<{ format: 'markdown'; include: readonly []; detail: 'auto' }>;
export const cellPointSchema: Readonly<Record<string, unknown>>;
export const cellSizeSchema: typeof cellPointSchema;
export const cellBoundsSchema: typeof cellPointSchema;
export type CanvasRecovery = Partial<{
  canvasId: string;
  pageId: string;
  documentId: string;
  requestId: string;
  recoveredCanvasId: string;
  baseVersion: string;
  currentVersion: string;
  fields: readonly string[];
  nextViewport: readonly [number, number, number, number];
}>;
export const canvasRecoveryProperties: Readonly<Record<keyof CanvasRecovery, unknown>>;
export const canvasFailureSchema: Readonly<Record<string, unknown>>;
export function canvasFailure<C extends string, T extends CanvasRecovery = CanvasRecovery>(
  code: C, message: string, details?: T
): { ok: false; code: C; message: string } & T;
export function canvasRequestIdentity(input: unknown): Pick<CanvasRecovery, 'canvasId' | 'pageId' | 'requestId'>;
export const canvasSummarySchema: Readonly<Record<string, unknown>>;
export const canvasCellCounts: Readonly<Record<'written' | 'styled' | 'affected', string>>;
export const canvasScriptRegions: Readonly<Partial<Record<string, readonly ['viewport'] | readonly ['at', 'size']>>>;
export function permissionFor(name: string, input?: {action?: unknown; mode?: unknown}): CanvasPermission;
export function permissionsFor(name: string, input?: {action?: unknown; context?: unknown; mode?: unknown}): readonly CanvasPermission[];

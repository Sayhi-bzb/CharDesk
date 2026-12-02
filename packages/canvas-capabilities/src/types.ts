export type AgentToolExecutionContext = Readonly<{
  signal?: AbortSignal;
  history?: 'inherit';
  readSnapshot?: true;
  authorize?: (name: string, input: Record<string, unknown>) => void;
}>;

export type AgentToolContentBlock =
  | Readonly<{ type: 'text'; text: string }>
  | Readonly<{ type: 'note'; text: string }>
  | Readonly<{
      type: 'image';
      mimeType: string;
      data: string;
      width: number;
      height: number;
      scale: number;
    }>;

export type AgentToolDefinition = Readonly<{
  name: string;
  title?: string;
  description: string;
  inputSchema: Readonly<Record<string, unknown>>;
  outputSchema?: Readonly<Record<string, unknown>>;
  readOnly?: boolean;
  execute: (
    input: Record<string, unknown>,
    context?: AgentToolExecutionContext
  ) => Promise<unknown> | unknown;
}>;

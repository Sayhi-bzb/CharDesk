export function fileCommand(args: readonly string[]) {
  if (args[0] === 'export') return { kind: 'export', args: args.slice(1) } as const;
  if (args[0] !== 'canvas') return;
  if (args[1] === 'manage' && args[2] === 'create')
    return { kind: 'create', args: args.slice(3) } as const;
  if (args[1] === 'read' && args.slice(2).some(arg => arg === '--source' || arg.startsWith('--source=')))
    return { kind: 'read', args: args.slice(2) } as const;
}

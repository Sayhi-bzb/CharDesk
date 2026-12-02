import type { LocalEndpoint } from '@chardesk/local-runtime/ipc';
import { basename } from 'node:path';
import { resolveAppPaths } from '@chardesk/local-runtime/appPaths';
import { openLocalWorkspace } from '@chardesk/local-runtime/localWorkspace';
import type { LocalSessions } from '@chardesk/local-runtime/sessions';
import { formatCellFrame } from '@chardesk/cell-core';
import { getGraphemeCellWidth } from '@chardesk/protocol';
import { createWelcomeDocument } from '@chardesk/local-runtime/welcome';
import { WelcomeAppearance } from '@chardesk/canvas-templates/welcome-appearance';
import { CanvasFile } from '@chardesk/local-runtime/document';
import { TerminalAppearanceRuntime } from './appearance.ts';
import type { ClipboardTextPreparation } from '@chardesk/editor-core/clipboard/commands';
import { TerminalSettingsStore, terminalSettingsPath } from './settings.ts';
import { createTextPreparation } from './text.ts';
import { parseOptions } from '@chardesk/local-runtime/options';
import { TerminalWorkspace } from '@chardesk/local-runtime/workspace';
import { WorkspacePersistence } from '@chardesk/local-runtime/persistence';
import { attachInputTrace } from './inputTrace.ts';
import { terminalKeyboardOptions } from './inputModifiers.ts';
import {
  attachTerminalPolicy,
  resolveTerminalPolicy,
  terminalRendererEnvironment,
} from './terminalPolicy.ts';
import type { TerminalUpdates } from './updates.ts';
import { joinTerminalCollaboration } from './collaboration.ts';

export async function runTerminal(
  args: string[] = process.argv.slice(2),
  host: { updates?: TerminalUpdates } = {}
) {
  if (args.slice(0, args.indexOf('--') < 0 ? args.length : args.indexOf('--')).includes('--help')) {
    console.log(
      'Terminal Unicode Canvas\n\nUsage: bun run start [files.chardesk…] [--blank] [--paste-mode auto|plain|ansi|markdown] [--workspace checkpoint.json] [--settings preferences.json] [--snapshot]\n       bun run start --join <collaboration-invite>\n\nHeader: Settings, Minimap, Sessions. Tab/Shift+Tab select footer Edit/Hand/Style; Enter activates; Shift+F2 tools; Shift+F3 characters; Shift+F4 templates; F6 switch; F8 find; F9 anchors; F10 open; F1 help.\nChanges save automatically. Workspace recovery is enabled. Requires Bun >=1.3.14.'
    );
  } else {
    let stopEndpoint: LocalEndpoint | undefined;
    let appearance: TerminalAppearanceRuntime | null = null;
    let settings: TerminalSettingsStore | null = null;
    let sessions: LocalSessions | null = null;
    let workspace: TerminalWorkspace | null = null;
    let persistence: WorkspacePersistence | null = null;
    let leaveRoom: (() => void) | undefined;
    try {
      const options = parseOptions(args);
      const paths = resolveAppPaths();
      if (!options.snapshot)
        settings = await TerminalSettingsStore.load(
          options.settingsPath ?? paths.settings,
          options.pasteMode ? { pasteMode: options.pasteMode } : {},
          !options.settingsPath && !paths.overridden ? terminalSettingsPath() : undefined
        );
      if (settings) appearance = new TerminalAppearanceRuntime(settings, Boolean(options.collaborationInvite));
      const prepareText: ClipboardTextPreparation = (...args) =>
        createTextPreparation(
          settings?.values.pasteMode ?? options.pasteMode,
          appearance ? () => appearance!.ensurePalette() : undefined,
          settings?.renderProfile,
          { sharedTheme: Boolean(options.collaborationInvite) }
        )(...args);
      const editorOptions = {
        prepareText,
        autoAnchors: () => settings?.renderProfile.markdownAutoAnchorsEnabled ?? true,
      };
      const first = options.files[0] ?? 'terminal-canvas.chardesk';
      if (options.snapshot) {
        const { model } = await CanvasFile.open(first, '', {
          ...editorOptions,
          ...(!options.files.length && !options.blank ? { document: createWelcomeDocument() } : {}),
        });
        try {
          model.viewport = { x: 0, y: 0, width: 80, height: 24 };
          console.log(
            formatCellFrame(
              model.frame(),
              (cell) => ({ text: cell.char, width: getGraphemeCellWidth(cell.char) }),
              { trimEnd: true }
            )
          );
        } finally {
          model.dispose();
        }
      } else {
        if (!process.stdin.isTTY || !process.stdout.isTTY)
          throw new Error('Use an interactive terminal, or pass --snapshot.');
        const opened = options.collaborationInvite
          ? null
          : await openLocalWorkspace(options, paths, editorOptions, [settings!.path!]);
        workspace = opened?.workspace ?? TerminalWorkspace.empty(editorOptions);
        sessions = opened?.sessions ?? null;
        persistence = opened?.persistence ?? null;
        if (options.collaborationInvite) {
          process.stderr.write('Joining shared canvas…\n');
          leaveRoom = await joinTerminalCollaboration(workspace.model, options.collaborationInvite);
        }
        const welcomeAppearance = new WelcomeAppearance(appearance!.getWelcomeAppearance);
        if (sessions) {
          const { startLocalEndpoint } = await import('@chardesk/local-runtime/ipc');
          stopEndpoint = await startLocalEndpoint(
            paths,
            workspace,
            sessions,
            () => {
              const snapshot = appearance!.getSnapshot();
              if (!snapshot.artifactPalette) return undefined;
              return {
                theme: snapshot.themeMode,
                palette: snapshot.artifactPalette,
              };
            },
            welcomeAppearance.project,
            async (content, format, foreground) => {
              const prepare = createTextPreparation(format, () => appearance!.ensurePalette(), settings?.renderProfile, {
                sharedTheme: Boolean(options.collaborationInvite),
              });
              const result = await prepare(content, { foreground: foreground ?? '#000000' });
              if (!result.richRows) throw new Error('Expected text material for canvas_write.');
              return result.richRows;
            }
          );
        }
        const restored = opened?.restored ?? false;
        const { model } = workspace;
        const { createCliRenderer, RGBA, NativeSession } = await import('@opentui/core');
        const { CanvasSurface } = await import('./surface.ts');
        const { attachControls } = await import('./controller.ts');
        const { createTerminalClipboardPort } = await import('./clipboard.ts');
        const nativeSession = new NativeSession(process.stdout);
        const renderer = await createCliRenderer({
          nativeSession,
          environment: terminalRendererEnvironment(),
          screenMode: 'alternate-screen',
          useMouse: true,
          useKittyKeyboard: terminalKeyboardOptions(process.env.TERM_PROGRAM),
          exitOnCtrlC: false,
          backgroundColor: RGBA.defaultBackground(),
          consoleMode: 'disabled',
          openConsoleOnError: false,
        }).catch(async (error) => {
          nativeSession.dispose();
          await nativeSession.closed.catch(() => {});
          throw error;
        });
        const clipboard = createTerminalClipboardPort(renderer);
        let detachTrace = () => {};
        let detachPolicy = () => {};
        let detach = () => {},
          closing = false;
        const onSignal = () => renderer.destroy();
        try {
          const surface = new CanvasSurface(
            renderer,
            model,
            leaveRoom ? 'Shared canvas' : workspace.active ? basename(workspace.active.path) : '',
            process.platform,
            !restored,
            resolveTerminalPolicy(process.env, renderer.capabilities),
            settings!,
            appearance!,
            welcomeAppearance,
            Boolean(options.collaborationInvite)
          );
          const copy = surface.messages;
          renderer.root.add(surface);
          void appearance!.refresh();
          detachPolicy = attachTerminalPolicy(
            renderer,
            (bytes) => nativeSession.write(bytes),
            (policy) => surface.setInputPolicy(policy)
          );
          const quit = () => {
            if (closing) return;
            closing = true;
            surface.cancelGesture();
            model.cancelPendingPaste();
            surface.closing = true;
            surface.feedback.issue('close');
            surface.requestRender();
            void (stopEndpoint?.pause() ?? Promise.resolve())
              .then(() => persistence?.close())
              .then(() => renderer.destroy())
              .catch((error) => {
                stopEndpoint?.resume();
                closing = false;
                surface.closing = false;
                if (!workspace!.files.some((file) => workspace!.errorFor(file)))
                  surface.feedback.issue('close', {
                    text: () => surface.t('Close blocked'),
                    kind: 'error',
                    detail: String(error.message ?? error),
                  });
                surface.requestRender();
              });
          };
          detach = attachControls(
            surface, quit, clipboard, opened?.workspace, opened?.sessions, host.updates
          );
          if (opened && !workspace.files.length)
            model.editor.commands.execute('terminal.documents', undefined, 'session-startup');
          if (process.env.CHARDESK_TRACE_INPUT)
            detachTrace = attachInputTrace(surface, process.env.CHARDESK_TRACE_INPUT);
          if (restored && persistence?.conflicts.length)
            surface.feedback.show(
              () => copy.recoveryConflict,
              'warning',
              persistence.conflicts.join('\n')
            );
          if (opened?.warnings.length)
            surface.feedback.show(
              () => surface.t('Recovery needs review'),
              'warning',
              opened.warnings.join('\n')
            );
          persistence?.start(workspace, {
            onStatus: (status) => {
              if (status.scope !== 'checkpoint') return;
              if (status.phase === 'error')
                surface.feedback.issue('checkpoint', {
                  text: () => surface.t('Recovery error'),
                  kind: 'error',
                  detail: status.message,
                });
              else if (status.phase === 'saved') surface.feedback.issue('checkpoint');
            },
          });
          renderer.on('render:error', (event: { error: unknown }) => {
            process.stderr.write(`Render failed: ${String(event.error)}\n`);
            process.exitCode = 1;
            renderer.destroy();
          });
          process.once('SIGTERM', onSignal);
          process.once('SIGINT', onSignal);
          await renderer.closed;
        } finally {
          process.off('SIGTERM', onSignal);
          process.off('SIGINT', onSignal);
          detachTrace();
          detachPolicy();
          detach();
          await stopEndpoint?.();
          await clipboard.dispose();
          renderer.destroy();
          await renderer.closed;
          await persistence?.close();
        }
      }
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    } finally {
      leaveRoom?.();
      appearance?.dispose();
      await settings?.flush();
      await persistence?.abandon();
      await stopEndpoint?.();
      await sessions?.dispose();
      workspace?.dispose();
    }
  }
}

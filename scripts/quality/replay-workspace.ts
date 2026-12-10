import { mkdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { atomicWrite, sourceDigest } from '../../packages/local-runtime/src/storage.ts';

export const replayPlaybackRates = [0.5, 1, 2] as const;

export type ReplayWorkspaceState = {
  lastRecording?: string;
  timelineOpen: boolean;
  playbackRate: (typeof replayPlaybackRates)[number];
};

export type ReplayViewState = {
  playheadOffset: number;
  canvasX: number;
  canvasY: number;
  timelineOffset: number;
  zoom: number;
  version?: string;
};

export class ReplayWorkspaceStore {
  readonly #sources = new Map<string, string>();
  readonly #pending = new Map<string, string>();
  readonly #protected = new Set<string>();
  readonly #errors = new Map<string, string>();
  #timer?: ReturnType<typeof setTimeout>;
  #writes = Promise.resolve();

  constructor(private readonly directory: string) {}

  get errors() {
    return [...this.#errors.values()];
  }

  async readWorkspace(): Promise<ReplayWorkspaceState> {
    const state = await this.#read(join(this.directory, 'workspace.json'));
    return {
      lastRecording: typeof state?.lastRecording === 'string' && isAbsolute(state.lastRecording)
        ? state.lastRecording : undefined,
      timelineOpen: state?.timelineOpen !== false,
      playbackRate: replayPlaybackRates.find((rate) => rate === state?.playbackRate) ?? 1,
    };
  }

  async readRecording(recording: string): Promise<ReplayViewState | undefined> {
    const state = await this.#read(this.#recordingPath(recording));
    if (!state) return;
    const { playheadOffset, canvasX, canvasY, timelineOffset, zoom, version } = state;
    if (typeof playheadOffset !== 'number' || !Number.isSafeInteger(playheadOffset) || playheadOffset < 0 ||
        typeof timelineOffset !== 'number' || !Number.isSafeInteger(timelineOffset) || timelineOffset < 0 ||
        typeof canvasX !== 'number' || !Number.isSafeInteger(canvasX) ||
        typeof canvasY !== 'number' || !Number.isSafeInteger(canvasY) ||
        typeof zoom !== 'number' || !Number.isFinite(zoom) || zoom < 0 || zoom > 1)
      return;
    return { playheadOffset, canvasX, canvasY, timelineOffset, zoom,
      version: typeof version === 'string' ? version : undefined };
  }

  remember(workspace: ReplayWorkspaceState, view?: ReplayViewState) {
    this.#stage(join(this.directory, 'workspace.json'), workspace);
    if (workspace.lastRecording && view) this.#stage(this.#recordingPath(workspace.lastRecording), view);
    if (this.#pending.size > 0 && !this.#timer) {
      this.#timer = setTimeout(() => { void this.flush(); }, 400);
      this.#timer.unref();
    }
  }

  flush() {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (!this.#pending.size) return this.#writes;
    const pending = [...this.#pending];
    this.#pending.clear();
    this.#writes = this.#writes.then(async () => {
      await Promise.all(pending.map(async ([path, source]) => {
        try {
          await mkdir(dirname(path), { recursive: true, mode: 0o700 });
          await atomicWrite(path, source);
          this.#errors.delete(path);
        } catch (error) {
          this.#errors.set(path, `Could not save Replay state at ${path}: ${String(error)}`);
          if (this.#sources.get(path) === source) this.#pending.set(path, source);
        }
      }));
    });
    return this.#writes;
  }

  #recordingPath(recording: string) {
    return join(this.directory, 'recordings', `${sourceDigest(recording)}.json`);
  }

  #stage(path: string, state: ReplayWorkspaceState | ReplayViewState) {
    if (this.#protected.has(path)) return;
    const source = JSON.stringify({ schemaVersion: 1, ...state }) + '\n';
    if (this.#sources.get(path) === source) return;
    this.#sources.set(path, source);
    this.#pending.set(path, source);
  }

  async #read(path: string): Promise<Record<string, unknown> | undefined> {
    try {
      const source = this.#sources.get(path) ?? await readFile(path, 'utf8');
      const state = JSON.parse(source);
      if (!state || state.schemaVersion !== 1) throw new Error('Unsupported Replay state format');
      this.#sources.set(path, JSON.stringify(state) + '\n');
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.#protected.add(path);
      this.#errors.set(path, `Replay state file preserved at ${path}: ${String(error)}`);
    }
  }
}

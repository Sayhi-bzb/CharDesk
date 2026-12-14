import { lstat, readdir, readFile, rmdir, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Glob } from 'bun';
import type { CellPlaneOperation } from '@chardesk/cell-plane';
import { historyActor, type CanvasReplayVersion, type HistoryActor } from '../../packages/local-runtime/src/canvasHistory.ts';
import type { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import type { CanvasActivityEvent } from '../../packages/local-runtime/src/agents.ts';
import { atomicWrite } from '../../packages/local-runtime/src/storage.ts';

import { decodeReplayActivity } from './replay-data.ts';
import { readReplayEditConnection } from './replay-edit.ts';
import { lockReplayWriter, REPLAY_WRITER_LOCK, ReplayWriterBusyError } from './replay-lock.ts';
export { decodeReplayActivity, versionAt } from './replay-data.ts';

export const REPLAY_LIBRARY = 'test-results/recordings';
export const REPLAY_ARCHIVE = 'recording.json';
export const REPLAY_LIVE = 'live.json';
export const REPLAY_EVENTS = 'events.jsonl';
export const REPLAY_DEMO_MARKER = '.live-agent-demo';
export const REPLAY_DEMO_STOP = '.stop-live-agent-demo';
export const REPLAY_HEARTBEAT_MS = 1000;
export const REPLAY_STALE_MS = REPLAY_HEARTBEAT_MS * 4;

export async function readLiveManifest(directory: string) {
  const source = await optionalText(join(directory, REPLAY_LIVE));
  if (source === undefined) return;
  const value = JSON.parse(source);
  if (value?.schemaVersion !== 1 || typeof value.title !== 'string' || !Number.isFinite(value.startedAt))
    throw new Error('Unsupported live recording format.');
  return { title: value.title as string, startedAt: value.startedAt as number,
    writerLock: value.writerLock === true, edit: readReplayEditConnection(value.edit) };
}

export type ReplayCall = {
  id: string;
  agentId: string;
  tool: string;
  startedAt: number;
  endedAt: number;
  status?: string;
  activityId?: number;
  bounds?: CanvasActivityEvent['bounds'];
  details?: unknown;
};

export type ReplayRecording = {
  schemaVersion: 1;
  title: string;
  evidence: 'recorded' | 'reconstructed' | 'simulated' | 'history unavailable';
  calls: ReplayCall[];
  versions: ReplayVersion[];
  activities?: ReplayActivity[];
  historyThrough?: number;
  recordedThrough?: number;
  initialViewport?: [number, number, number, number];
  sourceArchiveDigest?: string;
};

export type ReplayVersion = Omit<CanvasReplayVersion, 'actor'> & {
  actor: Omit<HistoryActor, 'agent'> & { agent?: { id: string } };
};
type ReplayEvent<Event = CanvasActivityEvent> = Event extends CanvasActivityEvent
  ? Omit<Event, 'agent'> & { agent: { id: string } }
  : never;
export type ReplayActivity = {
  timestamp: number;
  activityId?: number;
  event: ReplayEvent;
  highlightDurationMs?: number;
};

export function shortAgentIds(ids: Iterable<string>) {
  const aliases = new Map<string, string>();
  const lookup = (id: string) => {
    const known = aliases.get(id);
    if (known !== undefined) return known;
    const index = aliases.size;
    const letter = String.fromCharCode(97 + index % 26);
    const alias = index < 26 ? letter : `${letter}${Math.floor(index / 26) + 1}`;
    aliases.set(id, alias);
    return alias;
  };
  for (const id of ids) lookup(id);
  return lookup;
}

function withShortAgentIds(recording: ReplayRecording): ReplayRecording {
  const id = shortAgentIds(recording.calls.map((call) => call.agentId));
  return {
    ...recording,
    calls: recording.calls.map((call) => {
      const normalized: ReplayCall & { agentName?: string } = {
        ...call, agentId: id(call.agentId), bounds: replayBounds(call.bounds),
      };
      delete normalized.agentName;
      return normalized;
    }),
    versions: recording.versions.map(({ actor, ...version }) => ({
      ...version,
      actor: { ...actor, agent: actor.agent && { id: id(actor.agent.id) } },
    })),
    activities: recording.activities?.map(({ event, ...entry }) => ({
      ...entry, event: { ...event, agent: { id: id(event.agent.id) } },
    })),
  };
}

function alignReconstructedVersions(recording: ReplayRecording): ReplayRecording {
  if (recording.evidence !== 'reconstructed') return recording;
  const firstObservation = new Map<string, number>();
  for (const { event, timestamp } of recording.activities ?? []) {
    if (!('before' in event)) continue;
    firstObservation.set(event.version, Math.min(timestamp, firstObservation.get(event.version) ?? Infinity));
  }
  const versions = [...recording.versions];
  let latest = Infinity;
  for (let index = versions.length - 1; index >= 0; index--) {
    const version = versions[index]!;
    latest = Math.min(latest, version.timestamp, firstObservation.get(version.version) ?? Infinity);
    if (latest !== version.timestamp) versions[index] = { ...version, timestamp: latest };
  }
  return { ...recording, versions };
}

export type ArchivedOperation = Exclude<CellPlaneOperation, { payload: Uint8Array }> |
  (Omit<Extract<CellPlaneOperation, { payload: Uint8Array }>, 'payload' | 'foregroundModes'> & {
    payload: string;
    foregroundModes?: number[] | Record<string, number>;
  });
type ArchivedEvent<Event = ReplayEvent> = Event extends { before: CellPlaneOperation }
  ? Omit<Event, 'before' | 'after'> & { before: ArchivedOperation; after: ArchivedOperation }
  : Event;
export type ArchivedRecording = Omit<ReplayRecording, 'activities'> & {
  activities?: (Omit<ReplayActivity, 'event'> & { event: ArchivedEvent })[];
};

const encodeReplayOperation = (operation: CellPlaneOperation): ArchivedOperation => 'payload' in operation
    ? {
      ...operation, payload: Buffer.from(operation.payload).toString('base64'),
      foregroundModes: operation.foregroundModes && Array.from(operation.foregroundModes),
    }
    : operation;
export function encodeReplayActivity(entry: ReplayActivity): NonNullable<ArchivedRecording['activities']>[number] {
  const { event } = entry;
  return {
    ...entry,
    event: 'before' in event
      ? { ...event, before: encodeReplayOperation(event.before), after: encodeReplayOperation(event.after) }
      : event,
  };
}

export function serializeRecording(recording: ReplayRecording) {
  const normalized = withShortAgentIds(alignReconstructedVersions(recording));
  return JSON.stringify({
    ...normalized,
    activities: normalized.activities?.map(encodeReplayActivity),
  }) + '\n';
}

export function observeReplay(sessions: LocalSessions, events: ReplayActivity[]) {
  return sessions.agents.subscribeActivity((event) => {
    events.push({ timestamp: Date.now(), activityId: historyActor()?.activityId,
      event: { ...event, agent: { id: event.agent.id } } });
  });
}

export function withoutAgentFlags(argv: string[] | null) {
  if (!argv) return null;
  const args: string[] = [];
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === '--') return args.concat(argv.slice(index));
    if (arg === '--agent' || arg === '--agent-name') index++;
    else if (!arg.startsWith('--agent=') && !arg.startsWith('--agent-name=')) args.push(arg);
  }
  return args;
}

export function captureReplay(
  sessions: LocalSessions,
  canvasId: string,
  title: string,
  activities: readonly ReplayActivity[]
): ReplayRecording {
  const versions = sessions.content.history.replayVersions(canvasId);
  const byActivity = new Map(versions.map((entry) => [entry.actor.activityId, entry.version]));
  const byVersion = new Map(activities.map(({ event }) => [event.version, event]));
  const byCall = new Map(activities.map(({ activityId, event }) => [activityId, event]));
  const calls: ReplayCall[] = [];
  for (const read of [false, true]) {
    const total = sessions.agents.count(canvasId, read);
    for (let offset = 0; offset < total; offset += 100) {
      for (const activity of sessions.agents.list(canvasId, read, 100, offset)) {
        const version = byActivity.get(activity.id);
        const details = sessions.agents.details(canvasId, activity.id);
        calls.push({
          id: String(activity.id),
          agentId: activity.agentId,
          tool: activity.operation,
          startedAt: activity.startedAt,
          endedAt: activity.updatedAt,
          status: activity.status,
          activityId: activity.id,
          bounds: byCall.get(activity.id)?.bounds ?? (version ? byVersion.get(version)?.bounds : undefined),
          details: details && { ...details, argv: withoutAgentFlags(details.argv) },
        });
      }
    }
  }
  calls.sort((a, b) => a.startedAt - b.startedAt || Number(a.id) - Number(b.id));
  const saved = new Set(versions.map(({ version }) => version));
  return { schemaVersion: 1, title, calls, versions, evidence: 'recorded',
    activities: activities.filter(({ event }) =>
      event.canvasId === canvasId && (!('before' in event) || saved.has(event.version))) };
}

type RecordingMetadata = { revision: string; startedAt?: number };
export type ManagedReplayRecording = {
  directory: string;
  title: string;
  archive: string;
  revision: string;
  archived: boolean;
  startedAt: number;
  live?: 'live' | 'interrupted';
};

const archiveFlag = (archive: string) => `${archive}.archived`;
const archiveRevision = (file: Awaited<ReturnType<typeof stat>>) =>
  `${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`;

async function checkManagedRecording(record: ManagedReplayRecording, signal?: AbortSignal) {
  if (record.live) throw new Error('Finish the recording before archiving or deleting it.');
  const file = await lstat(record.archive);
  if (!file.isFile() || archiveRevision(file) !== record.revision ||
      await archived(record.archive, record.revision) !== record.archived)
    throw new Error('The recording has changed. Reopen Records and try again.');
  signal?.throwIfAborted();
}

async function archived(path: string, revision: string) {
  return (await optionalText(archiveFlag(path)))?.trim() === revision;
}

export async function setReplayArchived(record: ManagedReplayRecording, value: boolean, signal?: AbortSignal) {
  await checkManagedRecording(record, signal);
  if (value === record.archived) return;
  if (value) await atomicWrite(archiveFlag(record.archive), record.revision + '\n', async () => {
    await checkManagedRecording(record, signal);
  });
  else await unlink(archiveFlag(record.archive));
}

export async function removeReplayRecording(record: ManagedReplayRecording, signal?: AbortSignal) {
  await checkManagedRecording(record, signal);
  if (record.archive === join(record.directory, REPLAY_ARCHIVE) &&
      await optionalText(join(record.directory, REPLAY_LIVE)) !== undefined)
    await removeReplayLiveFiles(record.directory);
  await unlink(record.archive);
  try {
    if (await archived(record.archive, record.revision)) await unlink(archiveFlag(record.archive));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const archiveDirectory = dirname(record.archive);
  await removeEmptyReplayDirectory(archiveDirectory);
  if (archiveDirectory !== record.directory) await removeEmptyReplayDirectory(record.directory);
}

const replayDirectoryArtifacts = new Set([REPLAY_WRITER_LOCK, REPLAY_DEMO_MARKER, REPLAY_DEMO_STOP]);

async function emptyReplayArtifacts(directory: string) {
  if (!(await lstat(directory)).isDirectory()) return;
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.some(entry => !entry.isFile() || !replayDirectoryArtifacts.has(entry.name))) return;
  const files = await Promise.all(entries.map(entry => lstat(join(directory, entry.name))));
  if (files.some(file => !file.isFile() || file.size > 0)) return;
  return entries.map(entry => entry.name);
}

export async function removeEmptyReplayDirectory(directory: string) {
  try {
    let names = await emptyReplayArtifacts(directory);
    if (!names) return false;
    if (names.includes(REPLAY_WRITER_LOCK)) {
      lockReplayWriter(directory, false)[Symbol.dispose]();
      names = await emptyReplayArtifacts(directory);
      if (!names) return false;
    }
    for (const name of names) await unlink(join(directory, name));
    await rmdir(directory);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (error instanceof ReplayWriterBusyError || code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return false;
    throw error;
  }
}

export async function removeReplayLiveFiles(directory: string) {
  for (const name of [REPLAY_LIVE, REPLAY_EVENTS]) {
    try {
      await unlink(join(directory, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

export function createRecordingDiscovery(roots: readonly string[], includeLegacy: boolean) {
  const metadata = new Map<string, RecordingMetadata>();
  return () => discoverCanvasRecordings(roots, includeLegacy, metadata);
}

async function recordingMetadata(path: string, metadata?: Map<string, RecordingMetadata>) {
  let revision: string;
  try {
    revision = archiveRevision(await stat(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const cached = metadata?.get(path);
  if (cached?.revision === revision) return cached;
  const source = await optionalText(path);
  if (source === undefined) return;
  let startedAt: number | undefined;
  try {
    const archive = JSON.parse(source);
    if (archive?.schemaVersion === 1 &&
        (archive.evidence === 'recorded' || archive.evidence === 'reconstructed' || archive.evidence === 'simulated') &&
        Array.isArray(archive.versions) && archive.versions[0]?.checkpoint) {
      const firstFrame = archive.versions[0].timestamp;
      let first = Number.isFinite(firstFrame) ? firstFrame : Infinity;
      if (Array.isArray(archive.calls)) {
        for (const call of archive.calls) {
          if (Number.isFinite(call?.startedAt)) first = Math.min(first, call.startedAt);
        }
      }
      startedAt = first === Infinity ? -Infinity : first;
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const entry = { revision, startedAt };
  metadata?.set(path, entry);
  return entry;
}

async function findRecordingArchives(roots: readonly string[], includeLegacy: boolean) {
  const recordings = new Map<string, string | null>();
  for (const root of roots) {
    try {
      for await (const path of new Glob(`*/${REPLAY_ARCHIVE}`).scan({ cwd: root, absolute: true }))
        recordings.set(join(path, '..'), path);
      for await (const path of new Glob(`*/${REPLAY_LIVE}`).scan({ cwd: root, absolute: true })) {
        const directory = join(path, '..');
        if (!recordings.has(directory)) recordings.set(directory, path);
      }
      if (!includeLegacy) continue;
      for await (const path of new Glob('**/evidence/tool-calls.jsonl').scan({ cwd: root, absolute: true })) {
        const directory = join(path, '../..');
        if (!recordings.has(directory)) recordings.set(directory, null);
      }
      for await (const path of new Glob(`**/replay/${REPLAY_ARCHIVE}`).scan({ cwd: root, absolute: true })) {
        recordings.delete(join(path, '..'));
        const directory = join(path, '../..');
        recordings.set(directory, recordings.get(directory) ?? path);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return Array.from(recordings, ([directory, archive]) => ({ directory, title: basename(directory), archive }));
}

async function discoverCanvasRecordings(
  roots: readonly string[], includeLegacy: boolean, metadata?: Map<string, RecordingMetadata>
) {
  const entries = await findRecordingArchives(roots, includeLegacy);
  if (metadata) {
    const paths = new Set(entries.map(({ archive }) => archive));
    for (const path of metadata.keys()) if (!paths.has(path)) metadata.delete(path);
  }
  const records: ManagedReplayRecording[] = [];
  for (const { directory, title, archive } of entries) {
    if (!archive) continue;
    if (basename(archive) === REPLAY_LIVE) {
      try {
        const [manifest, log] = await Promise.all([
          readLiveManifest(directory), stat(join(directory, REPLAY_EVENTS)),
        ]);
        if (manifest) records.push({
          directory, title: manifest.title, archive,
          revision: `live:${manifest.startedAt}`, startedAt: manifest.startedAt, archived: false,
          live: Date.now() - log.mtimeMs < REPLAY_STALE_MS ? 'live' : 'interrupted',
        });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      }
      continue;
    }
    const info = await recordingMetadata(archive, metadata);
    if (info?.startedAt !== undefined)
      records.push({ directory, title, archive, revision: info.revision, startedAt: info.startedAt,
        archived: await archived(archive, info.revision) });
  }
  return records.sort((a, b) => b.startedAt - a.startedAt || a.title.localeCompare(b.title));
}

export async function discoverRecordings(
  roots: readonly string[], { includeLegacy = false, requireCanvas = false } = {}
) {
  if (requireCanvas) return (await discoverCanvasRecordings(roots, includeLegacy))
    .map(({ directory, title }) => ({ directory, title }));
  const entries = await findRecordingArchives(roots, includeLegacy);
  return entries
    .sort((a, b) => Number(Boolean(b.archive)) - Number(Boolean(a.archive)) || a.title.localeCompare(b.title))
    .map(({ directory, title }) => ({ directory, title }));
}

type RecordingEntry = { directory: string; title: string };

export function createRecordingSearch<Entry extends RecordingEntry>(recordings: readonly Entry[]) {
  const key = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\p{P}\s]+/gu, ' ').trim();
  const entries = recordings.map((entry) => ({ entry, title: key(entry.title) }));
  return (query: string) => {
    const phrase = key(query);
    if (!phrase) return [...recordings];
    const terms = phrase.split(' ');
    return entries
      .filter(({ title }) => terms.every((term) => title.includes(term)))
      .map(({ entry, title }) => ({
        entry,
        rank: title === phrase ? 0 : title.startsWith(phrase) ? 1 : title.includes(phrase) ? 2 : 3,
      }))
      .sort((a, b) => a.rank - b.rank)
      .map(({ entry }) => entry);
  };
}

async function optionalText(path: string) {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function replayBounds(value: unknown): ReplayCall['bounds'] {
  if (!value || typeof value !== 'object') return undefined;
  const { x, y, width, height } = Array.isArray(value)
    ? { x: value[0], y: value[1], width: value[2], height: value[3] }
    : value as NonNullable<ReplayCall['bounds']>;
  if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1)
    return undefined;
  return { x, y, width, height };
}

async function readArchive(directory: string) {
  return await optionalText(join(directory, REPLAY_ARCHIVE)) ??
    await optionalText(join(directory, 'replay', REPLAY_ARCHIVE));
}

export async function readRecording(directory: string): Promise<ReplayRecording> {
  const archive = await readArchive(directory);
  if (archive !== undefined) {
    const data = JSON.parse(archive) as ArchivedRecording | null;
    if (!data || data.schemaVersion !== 1 || typeof data.title !== 'string' ||
        !['recorded', 'reconstructed', 'simulated', 'history unavailable'].includes(data.evidence) ||
        !Array.isArray(data.calls) || !Array.isArray(data.versions) ||
        (data.activities !== undefined && !Array.isArray(data.activities)) ||
        (data.recordedThrough !== undefined && !Number.isFinite(data.recordedThrough)) ||
        (data.historyThrough !== undefined && !Number.isFinite(data.historyThrough)))
      throw new Error('Unsupported replay recording format.');
    if (data.calls.some((call) => !call || typeof call.id !== 'string' || typeof call.agentId !== 'string' ||
        typeof call.tool !== 'string' || !Number.isFinite(call.startedAt) ||
        !Number.isFinite(call.endedAt) || call.endedAt < call.startedAt))
      throw new Error('Invalid replay call interval.');
    if (data.versions.some((entry, index) => !entry || typeof entry.version !== 'string' ||
        !entry.actor || !entry.change || !Number.isFinite(entry.timestamp) ||
        (index === 0 ? !entry.checkpoint : entry.parentVersion !== data.versions[index - 1]!.version)))
      throw new Error('Invalid replay Canvas history.');
    return withShortAgentIds(alignReconstructedVersions({
      ...data,
      activities: data.activities?.map(decodeReplayActivity),
    }));
  }
  const trace = await readFile(join(directory, 'evidence/tool-calls.jsonl'), 'utf8');
  const manifest = await optionalText(join(directory, 'replay/manifest.json'));
  const steps = new Map<string, CanvasActivityEvent['bounds']>();
  for (const step of manifest ? JSON.parse(manifest).steps ?? [] : []) {
    const bounds = step.events?.map((event: CanvasActivityEvent) => replayBounds(event.bounds)).find(Boolean);
    if (bounds) steps.set(step.id, bounds);
  }
  const calls: ReplayCall[] = [];
  for (const line of trace.split('\n')) {
    if (!line.trim()) continue;
    const call = JSON.parse(line);
    if (typeof call.tool !== 'string' || !Number.isFinite(call.startedAt) ||
        !Number.isFinite(call.finishedAt) || call.finishedAt < call.startedAt) continue;
    const id = typeof call.id === 'string' ? call.id : `call-${String(calls.length + 1).padStart(4, '0')}`;
    calls.push({
      id,
      agentId: call.agent?.id ?? 'agent',
      tool: call.tool,
      startedAt: call.startedAt,
      endedAt: call.finishedAt,
      status: call.code === 0 ? 'completed' : call.code === undefined ? undefined : 'failed',
      bounds: steps.get(id) ?? replayBounds(call.output?.bounds),
      details: { input: call.input, output: call.output },
    });
  }
  calls.sort((a, b) => a.startedAt - b.startedAt);
  return withShortAgentIds({ schemaVersion: 1, title: basename(directory), evidence: 'history unavailable', calls, versions: [] });
}

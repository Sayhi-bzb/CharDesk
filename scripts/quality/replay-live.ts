import { lstat, open, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import type { LocalSessions } from '../../packages/local-runtime/src/sessions.ts';
import { atomicWrite } from '../../packages/local-runtime/src/storage.ts';
import { checkLegacyReplayWriter, lockReplayWriter } from './replay-lock.ts';
import type { ReplayEditConnection } from './replay-edit.ts';
import {
  decodeReplayActivity, encodeReplayActivity, readLiveManifest, removeEmptyReplayDirectory, removeReplayLiveFiles, REPLAY_ARCHIVE, REPLAY_EVENTS,
  REPLAY_HEARTBEAT_MS, REPLAY_LIVE, REPLAY_STALE_MS, serializeRecording, shortAgentIds, withoutAgentFlags,
  type ManagedReplayRecording, type ReplayActivity, type ReplayCall, type ReplayRecording, type ReplayVersion,
} from './replay-recording.ts';

type LiveBatch = {
  seq: number;
  at: number;
  calls: ReplayCall[];
  versions: ReplayVersion[];
  activities: ReturnType<typeof encodeReplayActivity>[];
};

export async function startLiveRecording(
  directory: string, title: string, sessions: LocalSessions, canvasId: string, activities: ReplayActivity[],
  edit?: ReplayEditConnection
) {
  await using setup = new AsyncDisposableStack();
  setup.use(lockReplayWriter(directory));
  const log = await open(join(directory, REPLAY_EVENTS), 'ax', 0o600);
  setup.use(log);
  const alias = shortAgentIds([]);
  const calls: ReplayCall[] = [];
  const startedAt = Date.now();
  const unsubscribe = sessions.agents.subscribeCalls((call) => {
    if (call.canvasId !== canvasId) return;
    const details = call.status === 'working' ? undefined : sessions.agents.details(canvasId, call.id);
    calls.push({
      id: String(call.id), activityId: call.id, agentId: alias(call.agentId), tool: call.operation,
      startedAt: call.startedAt, endedAt: call.updatedAt, status: call.status,
      details: details && { ...details, argv: withoutAgentFlags(details.argv) },
    });
  });
  setup.defer(unsubscribe);

  let seq = 0;
  let versionSequence = 0;
  let activityOffset = 0;
  let at = 0;
  let stopped = false;
  let finishedAt: number | undefined;
  let failure: unknown;
  let writing: Promise<void> | undefined;
  const saved = new Set<string>();
  let pending: ReplayActivity[] = [];

  async function flush(force = false) {
    const atNow = Math.max(at, Date.now());
    const versions = sessions.content.history.replayVersions(canvasId, versionSequence);
    for (const version of versions) saved.add(version.version);
    versionSequence = versions.at(-1)?.sequence ?? versionSequence;
    pending.push(...activities.slice(activityOffset));
    activityOffset = activities.length;
    const ready: LiveBatch['activities'] = [];
    pending = pending.filter((entry) => {
      if (entry.event.canvasId !== canvasId) return false;
      if ('before' in entry.event && !saved.has(entry.event.version)) return true;
      ready.push(encodeReplayActivity({
        ...entry, event: { ...entry.event, agent: { id: alias(entry.event.agent.id) } },
      }));
      return false;
    });
    if (!force && !calls.length && !versions.length && !ready.length && atNow - at < REPLAY_HEARTBEAT_MS) return;
    const batch: LiveBatch = {
      seq: ++seq, at: atNow, calls: calls.splice(0), activities: ready,
      versions: versions.map(({ actor, ...version }) => ({
        ...version, actor: { ...actor, agent: actor.agent && { id: alias(actor.agent.id) } },
      })),
    };
    await log.writeFile(JSON.stringify(batch) + '\n');
    at = atNow;
  }

  await flush();
  await atomicWrite(join(directory, REPLAY_LIVE),
    JSON.stringify({ schemaVersion: 1, startedAt, title, writerLock: true, edit }) + '\n', undefined, 0o600, false);

  const timer = setInterval(() => {
    if (writing || failure) return;
    writing = flush().catch((error) => { failure = error; }).finally(() => { writing = undefined; });
  }, 100);
  timer.unref();
  const resources = setup.move();
  return async (commit?: (at: number) => Promise<void>) => {
    if (stopped) return finishedAt;
    stopped = true;
    clearInterval(timer);
    unsubscribe();
    try {
      await writing;
      if (failure) throw failure;
      await flush(true);
      finishedAt = at;
      await commit?.(at);
      return finishedAt;
    } finally {
      await resources.disposeAsync();
    }
  };
}

export async function openLiveRecording(directory: string) {
  const manifest = await readLiveManifest(directory);
  if (!manifest) return;
  const log = await open(join(directory, REPLAY_EVENTS), 'r');
  const recording: ReplayRecording = {
    schemaVersion: 1, title: manifest.title, evidence: 'recorded', calls: [], versions: [], activities: [],
  };
  let seq = 0;
  let activityRevision = 0;
  let at = manifest.startedAt;
  let offset = 0;
  let pending = '';
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const decoder = new StringDecoder('utf8');
  const byCall = new Map<string, ReplayCall>();
  return {
    recording,
    edit: manifest.edit,
    startedAt: manifest.startedAt,
    get at() { return at; },
    get activityRevision() { return activityRevision; },
    close: () => log.close(),
    async archived() {
      try { return (await stat(join(directory, REPLAY_ARCHIVE))).isFile(); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        return false;
      }
    },
    async refresh(signal?: AbortSignal) {
      const changed = new Set<ReplayCall>();
      const limit = (await log.stat()).size;
      while (offset < limit) {
        signal?.throwIfAborted();
        const { bytesRead } = await log.read(buffer, 0, Math.min(buffer.length, limit - offset), offset);
        if (!bytesRead) break;
        offset += bytesRead;
        const lines = (pending + decoder.write(buffer.subarray(0, bytesRead))).split('\n');
        pending = lines.pop()!;
        for (const line of lines) {
          const batch = JSON.parse(line) as LiveBatch;
          if (batch.seq !== seq + 1 || !Number.isFinite(batch.at) || (seq > 0 && batch.at < at))
            throw new Error('Invalid live recording sequence.');
          for (const version of batch.versions) {
            const parent = recording.versions.at(-1)?.version;
            if (parent === undefined ? !version.checkpoint : version.parentVersion !== parent)
              throw new Error('Invalid live Canvas history.');
            recording.versions.push(version);
          }
          for (const update of batch.calls) {
            const previous = byCall.get(update.id);
            if (previous) {
              Object.assign(previous, update);
              changed.add(previous);
            } else {
              byCall.set(update.id, update);
              recording.calls.push(update);
              changed.add(update);
            }
          }
          for (const encoded of batch.activities) {
            const activity = decodeReplayActivity(encoded);
            recording.activities!.push(activity);
            const call = byCall.get(String(activity.activityId));
            if (call) call.bounds = activity.event.bounds;
          }
          if (batch.calls.length || batch.activities.length || batch.versions.some(version => version.actor.human))
            activityRevision++;
          at = batch.at;
          seq = batch.seq;
        }
      }
      return [...changed];
    },
  };
}

export type LiveRecording = NonNullable<Awaited<ReturnType<typeof openLiveRecording>>>;

export async function manageInterruptedReplay(
  record: ManagedReplayRecording, action: 'finish' | 'delete', signal?: AbortSignal
) {
  if (record.live !== 'interrupted') throw new Error('This recording is not interrupted.');
  signal?.throwIfAborted();
  const { directory } = record;
  using resources = new DisposableStack();
  resources.use(lockReplayWriter(directory));
  const events = join(directory, REPLAY_EVENTS);
  const path = join(directory, REPLAY_ARCHIVE);
  const changed = () => new Error('The recording has changed. Reopen Records and try again.');
  const verify = async () => {
    const [manifest, log, archive] = await Promise.all([
      readLiveManifest(directory), lstat(events), lstat(path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      }),
    ]);
    if (!manifest || !log.isFile() || archive || `live:${manifest.startedAt}` !== record.revision) throw changed();
    if (Date.now() - log.mtimeMs < REPLAY_STALE_MS) throw changed();
    signal?.throwIfAborted();
    return { manifest, log };
  };
  const initial = await verify();
  const beforeCommit = async () => {
    if (!initial.manifest.writerLock) await checkLegacyReplayWriter(events);
    const { log } = await verify();
    if (log.dev !== initial.log.dev || log.ino !== initial.log.ino || log.size !== initial.log.size ||
        log.mtimeMs !== initial.log.mtimeMs || log.ctimeMs !== initial.log.ctimeMs) throw changed();
  };
  if (action === 'finish') {
    const source = await openLiveRecording(directory);
    if (!source) throw changed();
    try {
      await source.refresh(signal);
      if (!source.recording.versions[0]?.checkpoint)
        throw new Error('The recording does not have a complete starting Canvas.');
      const calls = source.recording.calls.map((call) => call.status === 'working'
        ? { ...call, status: 'interrupted', endedAt: Math.max(call.startedAt, source.at) }
        : call);
      await atomicWrite(path, serializeRecording({
        ...source.recording, calls, recordedThrough: source.at, historyThrough: source.at,
      }), beforeCommit, 0o600, false);
    } finally {
      await source.close();
    }
  } else await beforeCommit();
  await removeReplayLiveFiles(directory);
  if (action === 'delete') {
    resources.dispose();
    await removeEmptyReplayDirectory(directory);
  }
}

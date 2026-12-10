type ReplayStatusSource = {
  evidence?: string;
  historyThrough?: number;
  initialViewport?: readonly number[];
};

const safeText = (value: string) => value.replace(/\p{Cc}/gu, ' ');

export function replayRecordingTitle(title: string) {
  return /^live-agent-demo\.[a-z0-9]{6}$/i.test(title) ? 'Live Agent Demo' : safeText(title);
}

export function replayStatusText(recording: ReplayStatusSource | undefined, time: number, message: string, tool?: string) {
  const evidence = recording?.historyThrough !== undefined
    ? time > recording.historyThrough ? 'Canvas history ends before this point' : 'Partial reconstruction'
    : recording?.evidence === 'reconstructed'
      ? recording.initialViewport ? 'Reconstructed · Regional starting snapshot' : 'Reconstructed'
      : recording?.evidence === 'simulated' ? 'Simulated demo'
        : recording?.evidence === 'history unavailable' ? 'Action log only · No Canvas frames' : '';
  return safeText([message || tool?.replace(/^canvas_/, ''), evidence].filter(Boolean).join('   ·   '));
}

import type { CanvasActivityEvent } from '@chardesk/local-runtime/agents';

export class ActivitySchedule {
  #previews = new Map<string, number>();

  place(event: { kind: CanvasActivityEvent['kind']; previewKey?: string }, timestamp: number, duration: number) {
    for (const [key, end] of this.#previews)
      if (end <= timestamp) this.#previews.delete(key);

    let start = timestamp;
    if (event.previewKey) {
      if ('before' in event) {
        start = this.#previews.get(event.previewKey) ?? timestamp;
        this.#previews.delete(event.previewKey);
      } else {
        this.#previews.set(event.previewKey, timestamp + duration);
      }
    }
    return { start, end: start + duration };
  }
}

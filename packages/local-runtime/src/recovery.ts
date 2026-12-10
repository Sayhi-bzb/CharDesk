export class CanvasRecoveryRequired extends Error {
  readonly code = 'canvas_recovered';
  constructor(
    readonly canvasId: string,
    readonly recoveredCanvasId: string,
    readonly canvasName: string
  ) {
    super(recoveryMessage(canvasName, recoveredCanvasId));
    this.name = 'CanvasRecoveryRequired';
  }
  result(referenceFor: (id: string) => string = (id) => id) {
    const recoveredCanvasId = referenceFor(this.recoveredCanvasId);
    return {
      ok: false,
      code: this.code,
      message: recoveryMessage(this.canvasName, recoveredCanvasId),
      canvasId: referenceFor(this.canvasId),
      recoveredCanvasId,
    };
  }
}

function recoveryMessage(name: string, id: string) {
  return `The original Canvas file is missing. Pending edits were recovered in "${name}" (${id}). Open that Canvas explicitly.`;
}

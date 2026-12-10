import { describe, it, expect, vi } from 'vitest';
import { isCanvasReference } from '@chardesk/canvas-capabilities/canvasReference';
import {
  resolveNextSessionName,
  createSessionId,
  normalizeSessionMode,
  withActiveCanvasSnapshot
} from './public';
import type {
  CanvasSessionDescriptor,
  CanvasSessionSnapshot,
} from './public';

describe('sessionHelpers', () => {
  describe('resolveNextSessionName', () => {
    it('should return "Canvas 1" for empty sessions', () => {
      expect(resolveNextSessionName([])).toBe('Canvas 1');
    });

    it('should return next number for sequential names', () => {
      const sessions: CanvasSessionDescriptor[] = [
        { id: '1', name: 'Canvas 1', mode: 'freeform' },
        { id: '2', name: 'Canvas 2', mode: 'freeform' }
      ];
      expect(resolveNextSessionName(sessions)).toBe('Canvas 3');
    });

    it('should find max number for non-sequential names', () => {
      const sessions: CanvasSessionDescriptor[] = [
        { id: '1', name: 'Canvas 5', mode: 'freeform' },
        { id: '2', name: 'Canvas 2', mode: 'freeform' }
      ];
      expect(resolveNextSessionName(sessions)).toBe('Canvas 6');
    });

    it('should ignore non-matching names', () => {
      const sessions: CanvasSessionDescriptor[] = [
        { id: '1', name: 'My Canvas', mode: 'freeform' },
        { id: '2', name: 'Canvas 3', mode: 'freeform' }
      ];
      expect(resolveNextSessionName(sessions)).toBe('Canvas 4');
    });

    it('should handle case-insensitive matching', () => {
      const sessions: CanvasSessionDescriptor[] = [
        { id: '1', name: 'CANVAS 5', mode: 'freeform' }
      ];
      expect(resolveNextSessionName(sessions)).toBe('Canvas 6');
    });
  });

  describe('createSessionId', () => {
    it('should create unique IDs', () => {
      const sessions: CanvasSessionDescriptor[] = [];
      const id1 = createSessionId(sessions);
      const id2 = createSessionId(sessions);
      expect(id1).not.toBe(id2);
      expect(isCanvasReference(id1)).toBe(true);
      expect(isCanvasReference(id2)).toBe(true);
    });

    it('should not use existing IDs', () => {
      const existingId = 'cv-test12345';
      const sessions: CanvasSessionDescriptor[] = [
        { id: existingId, name: 'Test', mode: 'freeform' }
      ];
      for (let i = 0; i < 10; i++) {
        const id = createSessionId(sessions);
        expect(id).not.toBe(existingId);
      }
    });

    it('should generate different IDs on collision', () => {
      const random = vi.spyOn(globalThis.crypto, 'getRandomValues');
      random.mockReturnValueOnce(new Uint8Array(5)).mockReturnValueOnce(new Uint8Array([0, 0, 0, 0, 1]));
      try {
        const sessions: CanvasSessionDescriptor[] = [{ id: 'cv-00000000', name: 'Test', mode: 'freeform' }];
        expect(createSessionId(sessions)).toBe('cv-00000001');
      } finally {
        random.mockRestore();
      }
    });
  });

  describe('normalizeSessionMode', () => {
    it('should flatten retired structured input to freeform', () => {
      expect(normalizeSessionMode('structured')).toBe('freeform');
    });

    it('should return freeform for freeform input', () => {
      expect(normalizeSessionMode('freeform')).toBe('freeform');
    });


    it('should return freeform for any other input', () => {
      expect(normalizeSessionMode(null)).toBe('freeform');
      expect(normalizeSessionMode(undefined)).toBe('freeform');
      expect(normalizeSessionMode('invalid')).toBe('freeform');
      expect(normalizeSessionMode(123)).toBe('freeform');
      expect(normalizeSessionMode({})).toBe('freeform');
    });
  });

  describe('withActiveCanvasSnapshot', () => {
    it('should update active session with snapshot', () => {
      const sessions: CanvasSessionSnapshot[] = [
        { id: '1', name: 'Canvas 1', mode: 'freeform', grid: [] },
        { id: '2', name: 'Canvas 2', mode: 'freeform', grid: [] }
      ];

      const result = withActiveCanvasSnapshot(sessions, '1', {
        mode: 'freeform',
        grid: [['key1', { char: 'A', color: '#000' }]]
      });

      expect(result[0].mode).toBe('freeform');
      expect(result[0].grid).toHaveLength(1);
      expect(result[1]).toEqual(sessions[1]);
    });

    it('should not modify non-active sessions', () => {
      const sessions: CanvasSessionSnapshot[] = [
        { id: '1', name: 'Canvas 1', mode: 'freeform', grid: [] },
        { id: '2', name: 'Canvas 2', mode: 'freeform', grid: [] }
      ];

      const result = withActiveCanvasSnapshot(sessions, '999', {
        mode: 'freeform',
        grid: []
      });

      expect(result).toEqual(sessions);
    });

  });
});

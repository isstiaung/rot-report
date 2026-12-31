import { describe, expect, it } from 'vitest';
import { SCRIPT } from '../src/dashboard';

describe('dashboard page script', () => {
  it('is valid JavaScript (a syntax error breaks every dashboard button)', () => {
    expect(() => new Function(SCRIPT)).not.toThrow();
  });
});

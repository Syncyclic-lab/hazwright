import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { latestEvery, replaces, typedText } from './saving';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('the safety copy of half-typed text', () => {
  test('is written while someone types without pausing', () => {
    const saved: string[] = [];
    const copy = latestEvery(250, (text: string) => saved.push(text));
    let typed = '';
    for (let key = 0; key < 25; key++) {
      copy.push((typed += 'x'));
      vi.advanceTimersByTime(80); // never 250 ms without a key
    }
    expect(saved.length).toBeGreaterThanOrEqual(6);
    expect(typed.length - saved[saved.length - 1].length).toBeLessThanOrEqual(3);
  });

  test('ends with the last thing typed', () => {
    const saved: string[] = [];
    const copy = latestEvery(250, (text: string) => saved.push(text));
    copy.push('Pum');
    copy.push('Pump');
    vi.advanceTimersByTime(1000);
    expect(saved).toEqual(['Pump']);
  });

  test('is not written after being cancelled, and works again afterwards', () => {
    const saved: string[] = [];
    const copy = latestEvery(250, (text: string) => saved.push(text));
    copy.push('gone');
    copy.cancel();
    vi.advanceTimersByTime(1000);
    copy.push('next');
    vi.advanceTimersByTime(250);
    expect(saved).toEqual(['next']);
  });
});

test('knows which actions would save words that a person typed', () => {
  expect(typedText({ do: 'addScenario', deviation: 'd', after: null, cause: 'Pump trips' })).toBe('Pump trips');
  expect(typedText({ do: 'setText', id: 's', field: 'detail', value: 'Overfill' })).toBe('Overfill');
  expect(typedText({ do: 'addItem', scenario: 's', kind: 'safeguard', text: 'LAH-102' })).toBe('LAH-102');
  expect(typedText({ do: 'editItem', link: 'l', text: 'LSHH-103', everywhere: true })).toBe('LSHH-103');
  // Nothing typed is at risk in these.
  expect(typedText({ do: 'addScenario', deviation: 'd', after: null, cause: '' })).toBeNull();
  expect(typedText({ do: 'delete', id: 's' })).toBeNull();
  expect(typedText({ do: 'addNode', name: 'Node 2', intent: '', deviations: [] })).toBeNull();
});

test('a newer save of the same words replaces the one that failed', () => {
  const old = { do: 'setText', id: 's', field: 'text', value: 'Pump trip' } as const;
  expect(replaces({ ...old, value: 'Pump trips' }, old)).toBe(true);
  expect(replaces({ ...old, field: 'detail' }, old)).toBe(false);
  const reword = { do: 'editItem', link: 'l', text: 'LAH', everywhere: true } as const;
  expect(replaces({ ...reword, text: 'LAH-102' }, reword)).toBe(true);
  // Two new causes are two causes, unless they are word for word the same entry.
  const add = { do: 'addScenario', deviation: 'd', after: null, cause: 'Pump trips' } as const;
  expect(replaces(add, add)).toBe(true);
  expect(replaces({ ...add, cause: 'Valve sticks' }, add)).toBe(false);
});

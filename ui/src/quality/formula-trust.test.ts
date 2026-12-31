import { describe, expect, it } from 'vitest';
import { formulaFingerprint, isFormulaApproved, rememberApprovedFormulas, type QualityConfig } from './quality-rules';

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
  };
}

describe('formulaFingerprint and approval persistence (Audit-3 Task 14 / M5)', () => {
  const cfg = (expr: string): QualityConfig => ({
    disabledBuiltins: [],
    rules: [
      {
        id: 'r1',
        name: 'High sev needs LOPA',
        enabled: true,
        severity: 'error',
        category: 'risk',
        mode: 'formula',
        expression: expr,
        message: 'Needs LOPA',
      },
    ],
  });

  it('produces identical fingerprints for identical formulas and new fingerprints when an expression changes', () => {
    const fp1 = formulaFingerprint(cfg('severityCode >= 4 && !hasLopa'));
    const fp2 = formulaFingerprint(cfg('severityCode >= 4 && !hasLopa'));
    const fpChanged = formulaFingerprint(cfg('severityCode >= 3 && !hasLopa'));

    expect(fp1).toBeTruthy();
    expect(fp1).toBe(fp2);
    expect(fpChanged).not.toBe(fp1);
    expect(formulaFingerprint({ disabledBuiltins: [], rules: [] })).toBe('');
  });

  it('remembers approved fingerprints across reopens and re-prompts when setup formulas change', () => {
    const storage = memoryStorage();
    const original = cfg('severityCode >= 4 && !hasLopa');
    const changed = cfg('severityCode >= 5 || safeguardCount == 0');

    expect(isFormulaApproved(original, storage)).toBe(false);
    rememberApprovedFormulas(original, storage);
    expect(isFormulaApproved(original, storage)).toBe(true);
    expect(isFormulaApproved(changed, storage)).toBe(false);
    expect(isFormulaApproved({ disabledBuiltins: [], rules: [] }, storage)).toBe(true);
  });
});

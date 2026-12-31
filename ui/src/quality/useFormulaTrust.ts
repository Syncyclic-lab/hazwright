import { useCallback, useMemo, useRef, useState } from 'react';
import type { Entries } from '../study/model';
import {
  formulaFingerprint,
  isFormulaApproved,
  QUALITY_CONFIG_ID,
  qualityConfigOf,
  rememberApprovedFormulas,
  type QualityConfig,
} from './quality-rules';

export interface FormulaTrustState {
  formulasApproved: boolean;
  approveFormulas: (nextConfig?: QualityConfig) => void;
  resetSessionTrust: () => void;
}

/**
 * Tracks trust approval for custom Quality formula rules (Audit-3 Task 14 / M5).
 *
 * Approval is keyed by a deterministic fingerprint of enabled formula expressions
 * and persisted in localStorage so:
 * - Reopening a study with already-approved formulas does not re-prompt.
 * - Loading an external study or `.hzsetup` file (`useSetup`) that introduces new
 *   or modified formula expressions immediately pauses evaluation until approved.
 * - Formulas authored locally in the Quality Check Builder are approved on save.
 */
export function useFormulaTrust(entries: Entries): FormulaTrustState {
  const qualityEntry = entries.get(QUALITY_CONFIG_ID);
  const qualityConfig = useMemo(() => qualityConfigOf(entries), [qualityEntry]);
  const fingerprint = useMemo(() => formulaFingerprint(qualityConfig), [qualityConfig]);
  const sessionApprovedRef = useRef<Set<string>>(new Set());
  const [tick, setTick] = useState(0);

  const formulasApproved = useMemo(() => {
    if (!fingerprint) return true;
    return isFormulaApproved(qualityConfig) || sessionApprovedRef.current.has(fingerprint);
  }, [fingerprint, qualityConfig, tick]);

  const approveFormulas = useCallback(
    (nextConfig?: QualityConfig) => {
      const target = nextConfig ?? qualityConfig;
      const fp = formulaFingerprint(target);
      if (!fp) return;
      rememberApprovedFormulas(target);
      sessionApprovedRef.current.add(fp);
      setTick((t) => t + 1);
    },
    [qualityConfig],
  );

  const resetSessionTrust = useCallback(() => {
    sessionApprovedRef.current.clear();
    setTick((t) => t + 1);
  }, []);

  return { formulasApproved, approveFormulas, resetSessionTrust };
}

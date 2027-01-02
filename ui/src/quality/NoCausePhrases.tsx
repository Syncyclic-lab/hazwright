import { useState } from 'react';
import { Button } from '../shared/ui';
import { NO_CAUSE_PHRASES } from '../study/no-cause';

/** The phrases that mark a row as "we looked and found nothing", for the team to read and change. */
export function NoCausePhrases({ phrases, skipped, onSave }: { phrases?: string[]; skipped: number; onSave: (next: string[] | undefined) => void }) {
  const saved = (phrases ?? NO_CAUSE_PHRASES).join('\n');
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? saved;
  return (
    <div className="quality-rule-form">
      <label className="quality-formula-field">
        <strong>Rows that say no cause was found</strong>
        <span>
          A row is not checked when its Cause starts with one of these, and it has no consequence, rating, safeguard or
          recommendation. One phrase on each line. A single word must be the whole Cause. Rows passed over now: {skipped}.
        </span>
        <textarea rows={6} aria-label="Phrases that say no cause was found" value={text} onChange={(e) => setDraft(e.target.value)} />
      </label>
      <div className="quality-head-right">
        <Button
          kind="primary"
          disabled={text === saved}
          onClick={() => {
            onSave(text.split('\n').map((l) => l.trim()).filter(Boolean));
            setDraft(null);
          }}
        >
          Save phrases
        </Button>
        {phrases && (
          <Button
            onClick={() => {
              onSave(undefined);
              setDraft(null);
            }}
          >
            Use the standard list
          </Button>
        )}
      </div>
    </div>
  );
}

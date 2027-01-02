// Offers to put an older study's Review column beside the row number. It is never moved unasked.
import type { Action } from '../study/api';
import type { Entries } from '../study/model';
import { moveReviewFirst } from '../study/review-column';
import { Button } from './ui';

export function ReviewFirst({ entries, send }: { entries: Entries; send: (action: Action) => void }) {
  const move = moveReviewFirst(entries);
  return move && (
    <div className="review-first">
      <Button onClick={() => send(move)}>Move Review next to the row number</Button>
      <span>It then stays in view when you scroll the worksheet sideways. Every answer is kept.</span>
    </div>
  );
}

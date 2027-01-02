// Rows where the team wrote that it looked and found no cause.

/**
 * How a team writes in the Cause box that it looked and found nothing. Such a row has
 * nothing to rate or protect against, so the checks pass over it and progress counts it as done. Shown, and changed,
 * under Customize checks.
 */
export const NO_CAUSE_PHRASES: readonly string[] = [
  'No causes',
  'No new causes',
  'No credible causes',
  'No significant causes',
  'No additional causes',
  'No further causes',
  'No other causes',
  'No new significant consequences',
  'No incidents',
  'No near misses',
  'There were no causes',
  'There were no incidents',
  'There were no MOCs',
  'There were no previous recommendations',
  'None identified',
  'None',
  'Not applicable',
  'N/A',
];

const plainWords = (text: string) =>
  text.toLowerCase().replace(/['’]/g, '').replace(/\s+/g, ' ').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

const USUAL = NO_CAUSE_PHRASES.map(plainWords);

/**
 * Whether a Cause box says that no cause was found: it starts with one of the phrases.
 * A phrase of one word must be the whole box, so "None of the pumps start" is a cause.
 */
export function statesNoCause(text: string, phrases: readonly string[] = NO_CAUSE_PHRASES): boolean {
  const said = plainWords(text);
  return (phrases === NO_CAUSE_PHRASES ? USUAL : phrases.map(plainWords)).some((start) => {
    if (!start) return false;
    if (said === start) return true;
    return start.includes(' ') && said.startsWith(start) && !/[a-z0-9]/.test(said[start.length]!);
  });
}

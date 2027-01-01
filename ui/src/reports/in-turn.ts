/**
 * Runs jobs one at a time, in the order they were asked for. A job that is no longer wanted
 * should look at its own AbortSignal when its turn comes, and stop there.
 */
export function inTurn(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (job) => {
    const mine = last.then(job);
    last = mine.catch(() => {});
    return mine;
  };
}

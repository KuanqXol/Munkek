/**
 * Shared serialization queue for all operations that read, validate, and mutate stock-impacting data
 * (orders, purchase receipts, stock tracking setup, stock adjustments).
 * Also uses Web Locks API in browsers when available to coordinate across tabs on the same profile.
 */

let tail: Promise<unknown> = Promise.resolve();

export function runStockTransaction<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: { request: <R>(name: string, cb: () => Promise<R>) => Promise<R> } }) : undefined;
    if (nav?.locks && typeof nav.locks.request === 'function') {
      return await nav.locks.request('munkek-stock-transaction-lock', fn);
    }
    return await fn();
  };

  const operation = tail.then(run, run);
  tail = operation.then(
    () => undefined,
    () => undefined
  );
  return operation;
}

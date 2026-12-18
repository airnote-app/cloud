/** A queued change dropped because one queued before it failed or was not sent */
export class SendCancelledError extends Error {
  constructor() {
    super('Change dropped after an earlier one failed');
    this.name = 'SendCancelledError';
  }
}

export interface SendTurn {
  /**
   * Waits for every earlier turn, then sends. If an earlier turn failed or was aborted, this
   * one was planned on a result the server never got: it sends nothing and throws
   * SendCancelledError.
   */
  send<T>(request: () => Promise<T>): Promise<T>;
  /**
   * Drops the turns queued behind this one (nothing sent, or its result must not be built
   * on). Only the first outcome counts: abort, or the outcome of send.
   */
  abort(): void;
  /**
   * Closes the turn once its caller is done, rollback included. Call it in every case. A turn
   * closed without an outcome counts as successful. Until every turn is closed, a turn reserved
   * after a failure is dropped as well: it was planned on a list the rollback has yet to fix.
   */
  release(): void;
}

/**
 * Sends changes one after another, in the order turns were reserved: a turn is taken the
 * moment the user acts, even if the request waits for something first (such as a save).
 */
export function createOrderedSendQueue(): { reserve(): SendTurn } {
  // Resolves true once every turn taken so far went through, false if one failed or was aborted
  let tail: Promise<boolean> = Promise.resolve(true);
  let openTurns = 0;

  return {
    reserve() {
      // Once all earlier turns are done, a new one starts clean
      const earlier = openTurns > 0 ? tail : Promise.resolve(true);
      openTurns += 1;
      let settle: (ok: boolean) => void = () => undefined;
      const mine = new Promise<boolean>((resolve) => {
        settle = resolve;
      });
      tail = earlier.then((earlierOk) => mine.then((ok) => earlierOk && ok));
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        settle(ok);
      };
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        finish(true);
        openTurns -= 1;
      };
      return {
        async send<T>(request: () => Promise<T>): Promise<T> {
          if (!(await earlier)) {
            finish(false);
            throw new SendCancelledError();
          }
          try {
            const result = await request();
            finish(true);
            return result;
          } catch (err) {
            finish(false);
            throw err;
          }
        },
        abort: () => finish(false),
        release: close,
      };
    },
  };
}

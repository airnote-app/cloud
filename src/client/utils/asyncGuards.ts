/**
 * Concurrency guards shared by workspace draft saving and locale preference persistence.
 * Pure TypeScript (no React / DOM dependency) so timing edge cases are directly unit-tested.
 */

export type FlushSaveOutcome = 'saved' | 'auth_expired' | 'conflict' | 'error';

export interface DraftDrainController<TDraft extends { pageId: string }> {
  hasPending: () => boolean;
  hasPendingForOtherPage: (pageId: string) => boolean;
  getPending: (pageId?: string) => TDraft | null;
  getAllPending: () => TDraft[];
  enqueue: (draft: TDraft) => void;
  clear: (pageId?: string) => void;
  invalidateSession: () => number;
  getSessionEpoch: () => number;
  /**
   * Drain all queued per-page drafts sequentially. Concurrent callers await the same
   * active drain loop, which only settles once every draft queued during the loop has
   * been saved or a save returns a non-'saved' outcome.
   */
  flush: (
    saveDraft: (
      draft: TDraft,
      options: { force: boolean; epoch: number },
    ) => Promise<FlushSaveOutcome>,
    options?: { force?: boolean },
  ) => Promise<FlushSaveOutcome>;
}

export function createDraftDrainController<
  TDraft extends { pageId: string },
>(): DraftDrainController<TDraft> {
  const pendingDrafts = new Map<string, TDraft>();
  let drainPromise: Promise<FlushSaveOutcome> | null = null;
  let inFlightPageId: string | null = null;
  let sessionEpoch = 0;

  return {
    hasPending: () => pendingDrafts.size > 0 || inFlightPageId !== null,
    hasPendingForOtherPage: (pageId: string) => {
      if (inFlightPageId !== null && inFlightPageId !== pageId) {
        return true;
      }
      for (const key of pendingDrafts.keys()) {
        if (key !== pageId) return true;
      }
      return false;
    },
    getPending: (pageId?: string) => {
      if (pageId !== undefined) {
        return pendingDrafts.get(pageId) ?? null;
      }
      const first = pendingDrafts.values().next();
      return first.done ? null : first.value;
    },
    getAllPending: () => Array.from(pendingDrafts.values()),
    enqueue: (draft: TDraft) => {
      pendingDrafts.set(draft.pageId, draft);
    },
    clear: (pageId?: string) => {
      if (pageId !== undefined) {
        pendingDrafts.delete(pageId);
      } else {
        pendingDrafts.clear();
      }
    },
    invalidateSession: () => {
      sessionEpoch += 1;
      pendingDrafts.clear();
      inFlightPageId = null;
      drainPromise = null;
      return sessionEpoch;
    },
    getSessionEpoch: () => sessionEpoch,
    flush: async (saveDraft, options) => {
      const reqEpoch = sessionEpoch;
      const force = Boolean(options?.force);

      while (drainPromise || pendingDrafts.size > 0) {
        if (drainPromise && !force) {
          const outcome = await drainPromise;
          if (sessionEpoch !== reqEpoch) return 'error';
          if (outcome !== 'saved') return outcome;
          continue;
        }
        if (pendingDrafts.size === 0) {
          return sessionEpoch === reqEpoch ? 'saved' : 'error';
        }

        const loopPromise = (async (): Promise<FlushSaveOutcome> => {
          while (pendingDrafts.size > 0 && sessionEpoch === reqEpoch) {
            const firstEntry = pendingDrafts.entries().next();
            if (firstEntry.done) break;
            const [pageId, draft] = firstEntry.value;
            pendingDrafts.delete(pageId);
            inFlightPageId = pageId;
            let outcome: FlushSaveOutcome;
            try {
              outcome = await saveDraft(draft, { force, epoch: reqEpoch });
            } finally {
              if (inFlightPageId === pageId) {
                inFlightPageId = null;
              }
            }
            if (sessionEpoch !== reqEpoch) {
              return 'error';
            }
            if (outcome !== 'saved') {
              if (!pendingDrafts.has(pageId)) {
                pendingDrafts.set(pageId, draft);
              }
              return outcome;
            }
          }
          return sessionEpoch === reqEpoch ? 'saved' : 'error';
        })();

        drainPromise = loopPromise;
        try {
          const outcome = await loopPromise;
          if (outcome !== 'saved') return outcome;
        } finally {
          if (drainPromise === loopPromise) {
            drainPromise = null;
          }
        }
      }

      return sessionEpoch === reqEpoch ? 'saved' : 'error';
    },
  };
}

export interface SerializedPreferenceController<TPref> {
  setCommitted: (pref: TPref) => void;
  invalidateSession: () => number;
  getSessionEpoch: () => number;
  getLastCommitted: () => TPref | undefined;
  getLatestDesired: () => TPref | undefined;
  isInFlight: () => boolean;
  update: (
    next: TPref,
    options: {
      shouldSkip?: (currentDesired: TPref | undefined, lastCommitted: TPref | undefined) => boolean;
      onOptimistic?: (next: TPref) => void;
      persist: (next: TPref) => Promise<{ applied: boolean; value: TPref }>;
      onLatestCommitted: (value: TPref, isStillLatest: () => boolean) => Promise<void> | void;
      onLatestRollback?: (
        committedValue: TPref | undefined,
        isStillLatest: () => boolean,
      ) => Promise<void> | void;
    },
  ) => Promise<boolean>;
}

export function createSerializedPreferenceController<TPref>(
  initial?: TPref,
): SerializedPreferenceController<TPref> {
  let lastCommitted: TPref | undefined = initial;
  let latestDesired: TPref | undefined = initial;
  let seq = 0;
  let sessionEpoch = 0;
  let inFlightCount = 0;
  let chain: Promise<void> = Promise.resolve();

  return {
    setCommitted: (pref: TPref) => {
      lastCommitted = pref;
      latestDesired = pref;
    },
    invalidateSession: () => {
      sessionEpoch += 1;
      seq += 1;
      return sessionEpoch;
    },
    getSessionEpoch: () => sessionEpoch,
    getLastCommitted: () => lastCommitted,
    getLatestDesired: () => latestDesired,
    isInFlight: () => inFlightCount > 0,
    update: (next, options) => {
      if (options.shouldSkip?.(latestDesired, lastCommitted)) {
        return Promise.resolve(false);
      }
      latestDesired = next;
      const mySeq = ++seq;
      const capturedEpoch = sessionEpoch;
      options.onOptimistic?.(next);
      inFlightCount += 1;

      const task = async (): Promise<boolean> => {
        const isStillLatest = () => sessionEpoch === capturedEpoch && mySeq === seq;
        try {
          if (sessionEpoch !== capturedEpoch) return false;
          const result = await options.persist(next);
          if (sessionEpoch !== capturedEpoch || !result.applied) {
            return false;
          }
          // Always record the last server-confirmed value, even if a newer click is queued
          lastCommitted = result.value;
          if (!isStillLatest()) {
            return false;
          }
          await options.onLatestCommitted(result.value, isStillLatest);
          return isStillLatest();
        } catch (err) {
          if (isStillLatest()) {
            latestDesired = lastCommitted;
            await options.onLatestRollback?.(lastCommitted, isStillLatest);
          }
          throw err;
        } finally {
          inFlightCount = Math.max(0, inFlightCount - 1);
        }
      };

      const chained = chain.then(task, task);
      chain = chained.then(
        () => undefined,
        () => undefined,
      );
      return chained;
    },
  };
}

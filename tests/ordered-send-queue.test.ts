import { describe, expect, it } from 'vitest';
import { SendCancelledError, createOrderedSendQueue } from '@client/utils/orderedSendQueue';

function deferred<T = void>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (err: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('createOrderedSendQueue', () => {
  it('sends in reservation order even when the first turn waits before sending', async () => {
    const queue = createOrderedSendQueue();
    const sent: string[] = [];
    const save = deferred();
    const first = queue.reserve();
    const second = queue.reserve();

    // The second change is ready at once; the first still waits for a save
    const secondDone = second.send(async () => {
      sent.push('second');
    });
    const firstDone = (async () => {
      await save.promise;
      await first.send(async () => {
        sent.push('first');
      });
    })();
    await flush();
    expect(sent).toEqual([]);

    save.resolve();
    await Promise.all([firstDone, secondDone]);
    expect(sent).toEqual(['first', 'second']);
  });

  it('drops turns queued behind one that is aborted, without sending them', async () => {
    const queue = createOrderedSendQueue();
    const sent: string[] = [];
    const first = queue.reserve();
    const second = queue.reserve();
    const third = queue.reserve();

    const secondDone = second.send(async () => sent.push('second'));
    const thirdDone = third.send(async () => sent.push('third'));
    first.abort();

    await expect(secondDone).rejects.toBeInstanceOf(SendCancelledError);
    await expect(thirdDone).rejects.toBeInstanceOf(SendCancelledError);
    expect(sent).toEqual([]);
  });

  it('drops turns queued behind a failed request, but not earlier ones', async () => {
    const queue = createOrderedSendQueue();
    const sent: string[] = [];
    const firstReply = deferred<string>();
    const first = queue.reserve();
    const second = queue.reserve();
    const third = queue.reserve();

    const firstDone = first.send(() => firstReply.promise);
    const secondDone = second.send(async () => {
      throw new Error('offline');
    });
    const thirdDone = third.send(async () => sent.push('third'));

    firstReply.resolve('ok');
    await expect(firstDone).resolves.toBe('ok');
    await expect(secondDone).rejects.toThrow('offline');
    await expect(thirdDone).rejects.toBeInstanceOf(SendCancelledError);
    expect(sent).toEqual([]);
  });

  it('does not drop an earlier turn when a later one aborts', async () => {
    const queue = createOrderedSendQueue();
    const save = deferred();
    const first = queue.reserve();
    const second = queue.reserve();

    second.abort();
    const firstDone = (async () => {
      await save.promise;
      return first.send(async () => 'sent');
    })();
    save.resolve();
    await expect(firstDone).resolves.toBe('sent');
  });

  it('keeps later turns waiting for the turns before a released one, then lets them through', async () => {
    const queue = createOrderedSendQueue();
    const sent: string[] = [];
    const firstReply = deferred();
    const first = queue.reserve();
    const second = queue.reserve();
    const third = queue.reserve();

    const firstDone = first.send(async () => {
      await firstReply.promise;
      sent.push('first');
    });
    second.release();
    const thirdDone = third.send(async () => sent.push('third'));
    await flush();
    expect(sent).toEqual([]);

    firstReply.resolve();
    await Promise.all([firstDone, thirdDone]);
    expect(sent).toEqual(['first', 'third']);
  });

  it('drops a turn taken while a failed one is still rolling back, then starts clean', async () => {
    const queue = createOrderedSendQueue();
    const failed = queue.reserve();
    await expect(
      failed.send(async () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');

    // The caller has not released yet (its rollback is still running): a drag made now was
    // planned on the list the rollback is about to replace
    const during = queue.reserve();
    await expect(during.send(async () => 'sent')).rejects.toBeInstanceOf(SendCancelledError);
    during.release();
    failed.release();

    const after = queue.reserve();
    await expect(after.send(async () => 'sent')).resolves.toBe('sent');
    after.release();
  });

  it('lets a turn through while a successful earlier one is still finishing up', async () => {
    const queue = createOrderedSendQueue();
    const first = queue.reserve();
    await expect(first.send(async () => 'first')).resolves.toBe('first');
    // first is still refreshing the list after its request (not released yet)
    const second = queue.reserve();
    await expect(second.send(async () => 'second')).resolves.toBe('second');
    first.release();
    second.release();
  });
});

/**
 * 多个保存调用共享同一个串行队列：一次排干期间只要还有待保存改动
 * （包括保存过程中新产生的改动），就继续写，直到全部落库或抛出错误。
 */
export function createSaveQueue(
  hasPending: () => boolean,
  saveNext: () => Promise<void>,
): () => Promise<void> {
  let running: Promise<void> | null = null;

  const drain = async (): Promise<void> => {
    while (hasPending()) await saveNext();
  };

  return async () => {
    let completed = false;
    while (!completed) {
      if (running) {
        await running;
        continue;
      }
      const current = drain();
      running = current;
      try {
        await current;
        completed = true;
      } finally {
        if (running === current) running = null;
      }
    }
  };
}

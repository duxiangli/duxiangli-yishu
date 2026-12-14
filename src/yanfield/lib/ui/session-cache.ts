"use client";

/**
 * 面板级内存快照。
 *
 * 宿主切到工作区聊天时，易书这棵 React 树会被整体卸载（standalone/main.tsx 的挂载清理
 * 会 unmount 根节点），切回来是一棵全新的树，所有 useState 都归零。这里放一份进程内缓存，
 * 让「切走再切回」能回到原样：
 *
 * - 只存对象引用、不做序列化：不碰 localStorage / sessionStorage，退出即消失，磁盘零残留；
 * - 不注册定时器、不挂事件监听：缓存自身没有副作用，界面卸载后不占 CPU；
 * - LRU 上限兜底（最近 12 条 ≈ 最近几本书），长时间写作不会把历史会话无限堆在内存里。
 */

const MAX_ENTRIES = 12;

/** 按插入顺序保序的 LRU：队首最久未用，队尾最新。 */
class SessionStore {
  private readonly entries = new Map<string, unknown>();

  constructor(private readonly capacity: number) {}

  /** 命中即「触碰」：挪到队尾，下一次淘汰才不会先丢它。 */
  read<T>(key: string): T | undefined {
    if (!this.entries.has(key)) return undefined;
    const value = this.entries.get(key) as T;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  write(key: string, value: unknown): void {
    this.entries.delete(key);
    this.entries.set(key, value);
    // 一次只可能超出 1 条（写入前已删同名键），但循环写法对容量变更更稳。
    while (this.entries.size > this.capacity) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

const store = new SessionStore(MAX_ENTRIES);

export function readSession<T>(key: string): T | undefined {
  return store.read<T>(key);
}

export function writeSession(key: string, value: unknown): void {
  store.write(key, value);
}

export function clearSessions(): void {
  store.clear();
}

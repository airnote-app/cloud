export interface RateBucket {
  failures: number;
  windowStart: number;
  lockedUntil: number | null;
}

/**
 * 限流桶存储（同步接口）：
 * - Node：进程内存（MemoryRateLimitStore，进程常驻）
 * - Cloudflare DO：SQLite 表 rate_limit_buckets（DoRateLimitStore），DO 休眠/重启后计数不丢失
 */
export interface RateLimitStore {
  get(key: string): RateBucket | undefined;
  set(key: string, bucket: RateBucket): void;
  delete(key: string): void;
  clear(): void;
  /** 删除已过期（锁定结束且窗口过期）的桶 */
  purgeExpired(now: number, windowMs: number): void;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly buckets = new Map<string, RateBucket>();

  get(key: string): RateBucket | undefined {
    const bucket = this.buckets.get(key);
    return bucket ? { ...bucket } : undefined;
  }

  set(key: string, bucket: RateBucket): void {
    this.buckets.set(key, { ...bucket });
  }

  delete(key: string): void {
    this.buckets.delete(key);
  }

  clear(): void {
    this.buckets.clear();
  }

  purgeExpired(now: number, windowMs: number): void {
    for (const [key, bucket] of this.buckets) {
      const lockOver = bucket.lockedUntil === null || bucket.lockedUntil <= now;
      if (lockOver && now - bucket.windowStart > windowMs) this.buckets.delete(key);
    }
  }
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiterOptions {
  maxFailures?: number;
  lockoutMs?: number;
  windowMs?: number;
  store?: RateLimitStore;
}

/**
 * IP + 账号双维度防爆破限流器：
 * 默认连续失败 5 次后锁定 15 分钟，登录成功时自动清零对应账号计数。
 */
export class DualDimensionRateLimiter {
  private readonly maxFailures: number;
  private readonly lockoutMs: number;
  private readonly windowMs: number;
  private readonly buckets: RateLimitStore;

  constructor(options: RateLimiterOptions = {}) {
    this.buckets = options.store ?? new MemoryRateLimitStore();
    this.maxFailures = options.maxFailures ?? 5;
    this.lockoutMs = options.lockoutMs ?? 15 * 60 * 1000;
    this.windowMs = options.windowMs ?? 15 * 60 * 1000;
  }

  private keys(scope: string, ip: string, account: string): [string, string] {
    const normAccount = account.trim().toLowerCase();
    return [`${scope}:ip:${ip}`, `${scope}:acct:${normAccount}`];
  }

  private checkKey(key: string, now: number): RateLimitCheckResult {
    const bucket = this.buckets.get(key);
    if (!bucket) return { allowed: true, retryAfterSeconds: 0 };

    if (bucket.lockedUntil !== null) {
      if (now < bucket.lockedUntil) {
        return {
          allowed: false,
          retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)),
        };
      }
      this.buckets.delete(key);
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (now - bucket.windowStart > this.windowMs) {
      this.buckets.delete(key);
    }

    return { allowed: true, retryAfterSeconds: 0 };
  }

  private failKey(key: string, now: number): void {
    const existing = this.buckets.get(key);
    if (!existing || now - existing.windowStart > this.windowMs) {
      const failures = 1;
      this.buckets.set(key, {
        failures,
        windowStart: now,
        lockedUntil: failures >= this.maxFailures ? now + this.lockoutMs : null,
      });
      return;
    }

    existing.failures += 1;
    if (existing.failures >= this.maxFailures) {
      existing.lockedUntil = now + this.lockoutMs;
    }
    this.buckets.set(key, existing);
  }

  check(scope: string, ip: string, account: string, now = Date.now()): RateLimitCheckResult {
    const [ipKey, acctKey] = this.keys(scope, ip, account);
    const ipRes = this.checkKey(ipKey, now);
    if (!ipRes.allowed) return ipRes;
    const acctRes = this.checkKey(acctKey, now);
    if (!acctRes.allowed) return acctRes;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /**
   * 并发安全地预占一次校验配额：在异步密码哈希前同步校验并计入次数，
   * 避免多个并发请求在密码校验完成前同时绕过限流上限。
   */
  tryAcquireAttempt(scope: string, ip: string, account: string, now = Date.now()): RateLimitCheckResult {
    const check = this.check(scope, ip, account, now);
    if (!check.allowed) return check;
    this.recordFailure(scope, ip, account, now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /**
   * 与 tryAcquireAttempt 配对使用：密码校验通过后撤销该次预占计数并清空账号维度桶。
   */
  releaseSuccessAttempt(scope: string, ip: string, account: string): void {
    const [ipKey, acctKey] = this.keys(scope, ip, account);
    this.buckets.delete(acctKey);
    const ipBucket = this.buckets.get(ipKey);
    if (!ipBucket) return;
    const nextFailures = ipBucket.failures - 1;
    if (nextFailures <= 0) {
      this.buckets.delete(ipKey);
      return;
    }
    this.buckets.set(ipKey, {
      ...ipBucket,
      failures: nextFailures,
      lockedUntil: nextFailures >= this.maxFailures ? ipBucket.lockedUntil : null,
    });
  }

  recordFailure(scope: string, ip: string, account: string, now = Date.now()): void {
    const [ipKey, acctKey] = this.keys(scope, ip, account);
    this.failKey(ipKey, now);
    this.failKey(acctKey, now);
  }

  recordSuccess(scope: string, ip: string, account: string): void {
    const [ipKey, acctKey] = this.keys(scope, ip, account);
    this.buckets.delete(acctKey);
    const ipBucket = this.buckets.get(ipKey);
    if (ipBucket && ipBucket.lockedUntil === null) {
      this.buckets.delete(ipKey);
    }
  }

  clear(): void {
    this.buckets.clear();
  }

  purgeExpired(now = Date.now()): void {
    this.buckets.purgeExpired(now, Math.max(this.windowMs, this.lockoutMs));
  }
}

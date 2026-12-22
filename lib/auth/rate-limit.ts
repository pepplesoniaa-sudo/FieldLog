export interface RateLimitCounterRecord {
  key: string;
  count: number;
  windowEnds: Date;
}

export interface RateLimitDb {
  rateLimitCounter: {
    findUnique(args: { where: { key: string } }): Promise<RateLimitCounterRecord | null>;
    upsert(args: {
      where: { key: string };
      create: { key: string; count: number; windowEnds: Date };
      update: { count: number; windowEnds?: Date };
    }): Promise<RateLimitCounterRecord>;
  };
}

export interface RateLimitCheckResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Persistent PostgreSQL rate-limit counter check (PRD 7.7, NA28).
 */
export async function checkRateLimit(
  db: RateLimitDb,
  key: string,
  limit: number,
  windowMs: number,
  now: Date = new Date()
): Promise<RateLimitCheckResult> {
  const existing = await db.rateLimitCounter.findUnique({ where: { key } });

  if (!existing || existing.windowEnds.getTime() <= now.getTime()) {
    const windowEnds = new Date(now.getTime() + windowMs);
    await db.rateLimitCounter.upsert({
      where: { key },
      create: { key, count: 1, windowEnds },
      update: { count: 1, windowEnds },
    });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= limit) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.windowEnds.getTime() - now.getTime()) / 1000)
    );
    return { allowed: false, retryAfterSeconds };
  }

  await db.rateLimitCounter.upsert({
    where: { key },
    create: { key, count: existing.count + 1, windowEnds: existing.windowEnds },
    update: { count: existing.count + 1 },
  });

  return { allowed: true, retryAfterSeconds: 0 };
}

export class TokenBucketRateLimiter {
  private capacity: number;
  private tokens: number;
  private refillRate: number; // tokens per second
  private lastRefill: number;

  constructor(rps: number) {
    this.capacity = rps;
    this.tokens = rps;
    this.refillRate = rps;
    this.lastRefill = Date.now();
  }

  public async acquireToken(): Promise<void> {
    while (true) {
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      // Wait for at least one token to refill
      const waitMs = Math.ceil((1 / this.refillRate) * 1000);
      await new Promise((resolve) => setTimeout(resolve, Math.max(waitMs, 20)));
    }
  }

  private refill(): void {
    const now = Date.now();
    const elapsedSeconds = (now - this.lastRefill) / 1000;
    const addedTokens = elapsedSeconds * this.refillRate;
    this.tokens = Math.min(this.capacity, this.tokens + addedTokens);
    this.lastRefill = now;
  }
}

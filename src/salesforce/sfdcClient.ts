import { config } from '../core/config';
import { TokenBucketRateLimiter } from '../outbound/rateLimiter';

export class SalesforceClient {
  private baseUrl: string;
  private rateLimiter: TokenBucketRateLimiter;

  constructor(rateLimiter: TokenBucketRateLimiter) {
    this.baseUrl = `http://localhost:${config.fakeSfPort}`;
    this.rateLimiter = rateLimiter;
  }

  public async updateRecord(
    objectType: 'Customer' | 'Contact',
    recordId: string,
    fields: Record<string, any>
  ): Promise<{ success: boolean; status: number }> {
    // Acquire token from rate limiter before firing request
    await this.rateLimiter.acquireToken();

    const url = `${this.baseUrl}/services/data/v60.0/sobjects/${objectType}/${recordId}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer fake-salesforce-token`,
    };

    if (!config.stripSyncHeader) {
      headers['X-Sync-Source'] = 'Tequity-Portal';
    }

    try {
      const resp = await fetch(url, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(fields),
      });

      return {
        success: resp.ok,
        status: resp.status,
      };
    } catch (err: any) {
      return {
        success: false,
        status: 503, // Service unavailable (e.g. outage)
      };
    }
  }
}

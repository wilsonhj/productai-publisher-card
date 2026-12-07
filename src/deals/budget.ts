import { DealsError } from '../contract.ts';

export class PilotBudget {
  private dispatched = 0;
  private feedbackDispatched = 0;
  private feedbackPending = 0;
  private settlements = new Set<() => void>();
  private readonly limit: number;
  private readonly feedbackLimit: number;

  constructor(limit: number, feedbackLimit: number) {
    this.limit = limit;
    this.feedbackLimit = feedbackLimit;
  }

  private requireRequestSlot() {
    if (this.dispatched >= this.limit) throw new DealsError(429, 'pilot_budget_exhausted');
  }

  dispatch() {
    this.requireRequestSlot();
    this.dispatched++;
  }

  // A report that finds the ceiling held only by reports not yet sent waits, until `deadline`,
  // for one of them to be sent or released, then is refused or proceeds on the real count.
  // Without a deadline it is refused at once. A wait that outlasts the deadline ends as a
  // timeout before dispatch.
  async withFeedback<T>(report: (markDispatched: () => void) => Promise<T>, deadline?: AbortSignal): Promise<T> {
    for (;;) {
      this.requireRequestSlot();
      if (this.feedbackDispatched + this.feedbackPending < this.feedbackLimit) break;
      if (!deadline || this.feedbackPending === 0) throw new DealsError(429, 'pilot_budget_exhausted');
      await this.nextSettlement(deadline);
    }
    this.feedbackPending++;
    let dispatched = false;
    try {
      return await report(() => {
        if (dispatched) return;
        dispatched = true;
        this.feedbackPending--;
        this.feedbackDispatched++;
        this.settle();
      });
    } finally {
      if (!dispatched) {
        this.feedbackPending--;
        this.settle();
      }
    }
  }

  private nextSettlement(deadline: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const timedOut = () => {
        this.settlements.delete(settled);
        reject(new DealsError(504, 'unavailable'));
      };
      const settled = () => {
        deadline.removeEventListener('abort', timedOut);
        resolve();
      };
      if (deadline.aborted) return timedOut();
      this.settlements.add(settled);
      deadline.addEventListener('abort', timedOut, { once: true });
    });
  }

  private settle() {
    const waiting = [...this.settlements];
    this.settlements.clear();
    for (const settled of waiting) settled();
  }

  snapshot() {
    return {
      limit: this.limit, dispatched: this.dispatched, remaining: this.limit - this.dispatched,
      feedbackLimit: this.feedbackLimit, feedbackDispatched: this.feedbackDispatched,
    };
  }
}

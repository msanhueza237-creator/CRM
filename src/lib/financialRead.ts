export class FinancialReadError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "FinancialReadError";
    this.status = status;
  }
}

export function isTransientFinancialError(error: unknown) {
  return error instanceof FinancialReadError && [0, 408, 502, 503, 504, 546].includes(error.status);
}

// Only the summary GET uses this retry. Never replay accounting writes.
export async function readFinancialSnapshot<T>(request: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    let rejectAborted: () => void = () => {};
    const aborted = new Promise<never>((_, reject) => {
      rejectAborted = () => reject(new FinancialReadError("La lectura financiera excedió el tiempo de espera.", 408));
      controller.signal.addEventListener("abort", rejectAborted, { once: true });
    });
    const timer = setTimeout(abort, 25000);
    try {
      return await Promise.race([request(controller.signal), aborted]);
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt || !isTransientFinancialError(error)) throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      controller.signal.removeEventListener("abort", rejectAborted);
    }
    await new Promise(resolve => setTimeout(resolve, 400));
  }
}

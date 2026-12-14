import type { Logger } from "probot";

interface HttpError {
  status?: number;
  response?: { headers?: Record<string, string | number | undefined> };
}

/** Whether trying again later could help. Errors other than HTTP responses count as retryable. */
export const isRetryable = (error: unknown): boolean => {
  if (error instanceof AggregateError) {
    return error.errors.some(isRetryable);
  }

  const { status, response } = error as HttpError;

  if (status === undefined || status === 429 || status >= 500) {
    return true;
  }

  // GitHub also uses 403 for rate limits
  const headers = response?.headers;
  return (
    status === 403 &&
    (headers?.["retry-after"] !== undefined ||
      String(headers?.["x-ratelimit-remaining"]) === "0")
  );
};

/** Log an error that a retry will not fix, such as a missing permission, and throw others */
export const logOrThrow = (
  error: unknown,
  log: Logger,
  details: object,
  message: string,
) => {
  if (isRetryable(error)) {
    throw error;
  }
  log.error({ err: error, ...details }, message);
};

const throwAll = (errors: unknown[]) => {
  if (errors.length === 1) {
    throw errors[0];
  }
  if (errors.length > 1) {
    throw new AggregateError(errors, `${errors.length} tasks failed`);
  }
};

/** Wait for every task, then throw if any failed, so that one failure does not stop the rest */
export const waitForAll = async (tasks: Promise<unknown>[]) => {
  const results = await Promise.allSettled(tasks);

  throwAll(
    results
      .filter((result) => result.status === "rejected")
      .map(({ reason }) => reason),
  );
};

/** Like `waitForAll`, but handles one item at a time, to stay clear of GitHub's rate limits */
export const forEachInOrder = async <T>(
  items: T[],
  task: (item: T) => Promise<unknown>,
) => {
  const errors: unknown[] = [];

  for (const item of items) {
    try {
      await task(item);
    } catch (error) {
      errors.push(error);
    }
  }

  throwAll(errors);
};

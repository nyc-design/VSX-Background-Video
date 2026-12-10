// How the engine's reads (mediabunny's UrlSource) recover from a failed request.
// mediabunny's own rule gives up on a suspected CORS failure only where `window` exists, and the engine
// runs in a Worker, so there it retried a source the browser refuses for ever ("Opening…" with no error).
// A browser hides why a cross-origin request failed, so the rule here goes by whether the source has
// ever answered: before its first answer a refused request is final, after it the connection dropped.

// A source that never answered gets this many tries, e.g. the editor's own origin while the network is down.
const FIRST_ANSWER_ATTEMPTS = 3;
// The longest wait between two tries once the source has answered.
const LONGEST_RETRY_SECONDS = 8;

// pageOrigin is the editor's origin, e.g. 'https://code.example.com'. Returns the fetchFn and
// getRetryDelay options for one UrlSource.
export function createReadRecovery({ pageOrigin, isOnline = () => navigator.onLine !== false, fetchFn = fetch }) {
  let answered = false;
  return {
    async fetchFn(url, requestInit) {
      const response = await fetchFn(url, requestInit);
      answered = true;
      return response;
    },
    // Seconds to wait before the next try, or null to give up. previousAttempts counts from 1.
    getRetryDelay(previousAttempts, error, url) {
      if (answered) return Math.min(2 ** (previousAttempts - 2), LONGEST_RETRY_SECONDS);
      let origin = null;
      try {
        origin = new URL(url instanceof Request ? url.url : url, pageOrigin).origin;
      } catch {
        // An unreadable URL is treated as another origin.
      }
      if (origin !== pageOrigin && isOnline()) return null;
      return previousAttempts < FIRST_ANSWER_ATTEMPTS ? 1 : null;
    },
  };
}

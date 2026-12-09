// Collapses the equivalent "the user came back" signals that arrive together.
//
// A tab switch fires `visibilitychange` and `focus` back to back, and a reconnect
// fires `online`/`pageshow` with them. Each of those used to start a full sidebar
// refresh, so one switch cost several identical rounds of requests.
//
// The guard is the in-flight round, not a timer: the first signal starts the
// refresh immediately, and any signal that arrives while that round is still
// pending joins it instead of firing a second copy. As soon as the round settles
// the next signal is let through, so a genuinely new refresh is never delayed or
// lost — it only has to share the round that is already fetching the same
// snapshot.
export function createSingleFlightRunner(run) {
  let inFlight = null;

  const schedule = () => {
    if (inFlight) return false;

    // Claim the slot before running so a signal raised from inside `run` (a
    // listener that fires reactively) cannot start a second round.
    inFlight = true;
    let result;
    try {
      result = run();
    } catch (error) {
      inFlight = null;
      return true;
    }

    const round = Promise.resolve(result)
      .catch(() => {})
      .then(() => {
        if (inFlight === round) inFlight = null;
      });
    inFlight = round;
    return true;
  };

  return {
    schedule,
    cancel: () => { inFlight = null; },
    isRunning: () => Boolean(inFlight),
  };
}

// Where the service gets "now". Production uses the real clock;
// tests use a fake one they move by hand, so nothing waits in real time.

export const systemClock = {
  now: () => new Date(),
};

export function createFakeClock(startIso) {
  let current = new Date(startIso);
  return {
    now: () => new Date(current),
    set(iso) {
      current = new Date(iso);
    },
    advance(ms) {
      current = new Date(current.getTime() + ms);
    },
  };
}

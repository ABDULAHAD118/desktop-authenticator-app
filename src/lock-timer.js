// Privacy screen timing: how long the window may stay hidden before unlocking is required.
// `after` is in seconds; 0 means as soon as the window is hidden.
const LOCK_AFTER = [0, 10, 20, 60, 600];
const DEFAULT_AFTER = 0;

const normalizeAfter = value => {
  const seconds = Number(value);
  return LOCK_AFTER.includes(seconds) ? seconds : DEFAULT_AFTER;
};

// Like the phone app, only time spent hidden counts; an open window never locks by itself
// (locking the computer's screen or putting it to sleep locks the app separately).
function shouldLock({ now, hiddenSince, after }) {
  return hiddenSince != null && now - hiddenSince >= after * 1000;
}

module.exports = { LOCK_AFTER, DEFAULT_AFTER, normalizeAfter, shouldLock };

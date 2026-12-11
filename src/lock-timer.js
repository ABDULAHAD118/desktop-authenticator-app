// Auto-lock timing. `after` is in seconds; 0 means lock as soon as the window is hidden.
const LOCK_AFTER = [0, 10, 30, 60, 600];
const DEFAULT_AFTER = 0;

const normalizeAfter = value => {
  const seconds = Number(value);
  return LOCK_AFTER.includes(seconds) ? seconds : DEFAULT_AFTER;
};

// hiddenSince is null while the window is visible, so the idle clock only runs while visible.
function shouldLock({ now, lastActivity, hiddenSince, after }) {
  if (hiddenSince != null) return after === 0 || now - hiddenSince >= after * 1000;
  return after > 0 && now - lastActivity >= after * 1000;
}

module.exports = { LOCK_AFTER, DEFAULT_AFTER, normalizeAfter, shouldLock };

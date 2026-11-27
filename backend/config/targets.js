const { ASPECTS } = require('./aspects');

/**
 * Who may see the departments' targets.
 *
 * The shop named three for the whole picture: the CEO, the Managing
 * Director and the Super Admin. Deliberately a list rather than a
 * level — level 3 would quietly include the COO, and the shop did not
 * say the COO.
 */
const TARGET_ROLES = ['CEO', 'Managing Director', 'Super Admin'];
const maySeeTargets = (role) => TARGET_ROLES.includes(role);

/**
 * Which departments a person may see the targets of.
 *
 * The three roles above see all of them. A head of department sees the
 * ones they run and no others — they are the person being measured, and
 * somebody told to reach GH₵70,000 who cannot see how far along they
 * are is being asked to aim in the dark.
 *
 * An empty list is a head who runs nothing yet: they see no targets
 * rather than all of them, which is the same rule My Department
 * already applies to stock.
 *
 * Returns null for anybody with no business here at all, so a caller
 * can tell "none of them" from "not allowed".
 */
const DEPARTMENT_KEYS = ASPECTS.map((a) => a.key).filter((k) => k !== 'other');

const targetsVisibleTo = (user) => {
  if (maySeeTargets(user?.role)) return DEPARTMENT_KEYS;
  if (user?.role === 'Head of Department') {
    return (user.departments || [])
      .map((d) => String(d).toLowerCase().trim())
      .filter((d) => DEPARTMENT_KEYS.includes(d));
  }
  return null;
};

/** Whoever may set a target, as opposed to look at one. */
const maySetTargets = (role) => maySeeTargets(role);

module.exports = {
  TARGET_ROLES, maySeeTargets, maySetTargets, targetsVisibleTo, DEPARTMENT_KEYS,
};

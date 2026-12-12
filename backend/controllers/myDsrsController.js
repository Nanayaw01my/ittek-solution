const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Dispatch = require('../models/Dispatch');
const { ASPECTS } = require('../config/aspects');

/**
 * A head of department's own sellers.
 *
 * The shop's heads take people on to sell for them, and until now the
 * only hands that could create an account were the CEO's. So a head
 * who found a good rep on Monday waited for the CEO to be free before
 * that rep could carry a sheet.
 *
 * What a head may create here is deliberately one thing and no other:
 * a Field Agent, under their own department, registered to them. They
 * cannot choose the role, cannot choose the department, and cannot
 * touch anybody they did not take on. Everything else about accounts
 * stays with the CEO.
 *
 * Why it matters beyond convenience: `registered_by` is what makes a
 * DSR's selling count towards their head's target. Letting a head
 * register their own people is letting them build their own team, and
 * the figure follows.
 */

const labelOf = (key) => (ASPECTS.find((a) => a.key === key) || {}).label || key;

/**
 * The one department this head runs, or null.
 *
 * A head running two has no single department to put a new seller in,
 * and guessing would file somebody's selling under a target it does
 * not belong to. They are told to ask the CEO rather than guessed at.
 */
const departmentsOf = (user) => (user?.departments || [])
  .map((d) => String(d).toLowerCase().trim())
  .filter(Boolean);

const departmentOf = (user) => {
  const runs = departmentsOf(user);
  return runs.length === 1 ? runs[0] : null;
};

/**
 * Why a head cannot register anybody, in words that name the remedy.
 *
 * "More than one department, or none at all" was one sentence covering
 * two different problems with two different fixes, read by somebody
 * standing in front of the screen wanting to get on. The server knows
 * which it is, so it says.
 */
const blockedBecause = (user) => {
  const runs = departmentsOf(user);
  if (runs.length === 0) {
    return 'No department is set on your account yet, so there is nothing to '
      + 'register a seller under. Ask the CEO to set your department on the '
      + 'Users screen — the same setting decides what you see on Targets.';
  }
  if (runs.length > 1) {
    return `Your account runs ${runs.length} departments (${runs.join(', ')}), so there `
      + 'is no single one to register a seller under. Ask the CEO to add them, '
      + 'or to leave just the department these sellers belong to on your account.';
  }
  return null;
};

const mine = (req) => ({ role: 'Field Agent', registered_by: req.user._id });

/**
 * GET /api/my-dsrs
 *
 * The sellers this head has taken on, with what each is carrying.
 */
const listMyDsrs = async (req, res) => {
  try {
    const department = departmentOf(req.user);

    const dsrs = await User.find(mine(req))
      .select('username email is_active departments created_at createdAt')
      .sort({ username: 1 })
      .lean();

    /**
     * What each is holding right now. A head looking at this list is
     * usually asking "who still has my goods", and sending them to
     * another screen to find out would be the wrong answer.
     */
    const ids = dsrs.map((d) => d._id);
    const sheets = ids.length
      ? await Dispatch.find({ agent_user_id: { $in: ids }, status: { $ne: 'closed' } })
        .select('agent_user_id dispatch_no')
        .lean()
      : [];

    const openBy = new Map();
    for (const sheet of sheets) {
      const key = String(sheet.agent_user_id);
      openBy.set(key, (openBy.get(key) || 0) + 1);
    }

    return res.status(200).json({
      success: true,
      data: {
        department,
        department_label: department ? labelOf(department) : null,
        /** No single department means nothing can be registered here. */
        may_add: Boolean(department),
        /** Which of the two it is, and what to do about it. */
        blocked_because: blockedBecause(req.user),
        dsrs: dsrs.map((d) => ({
          _id: d._id,
          username: d.username,
          email: d.email || '',
          is_active: d.is_active !== false,
          departments: d.departments || [],
          open_sheets: openBy.get(String(d._id)) || 0,
          added_at: d.created_at || d.createdAt || null,
        })),
      },
    });
  } catch (err) {
    console.error('List my DSRs error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/my-dsrs
 *
 * Take a seller on. The role and the department are decided here, not
 * sent by the screen — a request that could name either would be a
 * head of department able to mint any account they liked.
 */
const addMyDsr = async (req, res) => {
  try {
    const department = departmentOf(req.user);
    if (!department) {
      return res.status(400).json({ success: false, message: blockedBecause(req.user) });
    }

    const username = String(req.body?.username || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const email = String(req.body?.email || '').trim().toLowerCase();

    if (username.length < 3) {
      return res.status(400).json({ success: false, message: 'Give them a username of at least 3 letters.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ success: false, message: 'The password must be at least 6 characters.' });
    }

    const clash = await User.findOne(
      email ? { $or: [{ username }, { email }] } : { username }
    ).select('username').lean();
    if (clash) {
      return res.status(409).json({
        success: false,
        message: clash.username === username
          ? `Somebody already signs in as "${username}". Pick another name.`
          : 'That email address is already on another account.',
      });
    }

    const dsr = await User.create({
      username,
      ...(email ? { email } : {}),
      password,
      // Fixed here. Nothing the screen sends can change either.
      role: 'Field Agent',
      departments: [department],
      created_by: req.user._id,
      registered_by: req.user._id,
    });

    return res.status(201).json({
      success: true,
      data: {
        _id: dsr._id,
        username: dsr.username,
        departments: dsr.departments,
        message: `${username} can now carry a sheet for ${labelOf(department)}. `
          + 'What they sell counts towards your target.',
      },
    });
  } catch (err) {
    console.error('Add DSR error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * PUT /api/my-dsrs/:id
 *
 * Turn a seller off or back on, or give them a new password when they
 * have forgotten it. Only their own, and only these two things.
 */
const updateMyDsr = async (req, res) => {
  try {
    const dsr = await User.findOne({ _id: req.params.id, ...mine(req) });
    if (!dsr) {
      return res.status(404).json({
        success: false,
        message: 'That seller is not one of yours.',
      });
    }

    if (req.body?.is_active !== undefined) {
      const turningOff = !req.body.is_active;
      /**
       * Somebody still holding goods keeps their account. Switching
       * them off would leave stock out on a sheet nobody can settle
       * except at the counter, and the goods would quietly stop being
       * anybody's problem.
       */
      if (turningOff) {
        const open = await Dispatch.countDocuments({
          agent_user_id: dsr._id,
          status: { $ne: 'closed' },
        });
        if (open > 0) {
          return res.status(409).json({
            success: false,
            message: `${dsr.username} still has ${open} open sheet${open === 1 ? '' : 's'}. `
              + 'Take the goods back or close the sheet first.',
          });
        }
      }
      dsr.is_active = !!req.body.is_active;
    }

    if (req.body?.password !== undefined) {
      const password = String(req.body.password);
      if (password.length < 6) {
        return res.status(400).json({ success: false, message: 'The password must be at least 6 characters.' });
      }
      dsr.password = password;
    }

    await dsr.save();

    return res.status(200).json({
      success: true,
      data: {
        _id: dsr._id,
        username: dsr.username,
        is_active: dsr.is_active,
        message: 'Saved.',
      },
    });
  } catch (err) {
    console.error('Update DSR error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

module.exports = { listMyDsrs, addMyDsr, updateMyDsr };

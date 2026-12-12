const express = require('express');

const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { auditLog } = require('../middleware/auditLogger');
const { listMyDsrs, addMyDsr, updateMyDsr } = require('../controllers/myDsrsController');

/**
 * A head of department's own sellers.
 *
 * Heads only. Not a level: level 2 would take in Managers, and a
 * Manager has no department for a new seller to belong to — the whole
 * point of the record is which head's target the selling builds.
 *
 * The CEO is not here either, and that is deliberate rather than an
 * oversight: the CEO takes staff on through Users, where the role and
 * the department are theirs to choose. This screen exists to let a
 * head do one narrow thing for themselves.
 */
const headsOnly = (req, res, next) => {
  if (req.user?.role !== 'Head of Department') {
    return res.status(403).json({
      success: false,
      message: 'Only a head of department registers sellers here.',
    });
  }
  next();
};

router.use(authenticate, headsOnly);

router.get('/', listMyDsrs);
router.post('/', auditLog('ADD_DSR'), addMyDsr);
router.put('/:id', auditLog('UPDATE_DSR'), updateMyDsr);

module.exports = router;

const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

/**
 * Email is optional, so its uniqueness has to be stated carefully.
 *
 * A plain unique index counts a missing field as null and treats every such
 * document as holding the same value — so the first user without an email is
 * accepted and the second is rejected as a duplicate. That is what "Username
 * or email already exists" was: not a name clash at all, just a second user
 * created without an email address.
 *
 * `sparse` fixes the missing case but not a stored null, and it does not
 * rebuild an index that already exists in the database. A partial index is the
 * exact statement of the rule: only documents whose email is actually a string
 * are indexed, and among those it must be unique.
 */
const EMAIL_INDEX_NAME = 'email_unique_when_set';
const EMAIL_PARTIAL_FILTER = { email: { $type: 'string' } };

const UserSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: [true, 'Username is required'],
      unique: true,
      trim: true,
      lowercase: true,
      minlength: [3, 'Username must be at least 3 characters'],
      maxlength: [50, 'Username cannot exceed 50 characters'],
    },
    email: {
      // Optional. Uniqueness is declared as a partial index below rather than
      // here — see the note on that index.
      type: String,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Please provide a valid email'],
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: [6, 'Password must be at least 6 characters'],
      select: false,
    },
    role: {
      type: String,
      // Field Agent is a DSR out on the field. They carry goods and nothing
      // else: one screen, no till, and no way to take money — the accounting
      // is done at the shop with a manager present.
      // Engineer is Sales by another name: the same access, the same limits,
      // kept separate only so the shop can see who sold or serviced what.
      enum: ['Super Admin', 'CEO', 'COO', 'Managing Director', 'Manager',
        'Head of Department', 'Sales', 'Engineer', 'Field Agent'],
      required: [true, 'Role is required'],
    },
    is_active: {
      type: Boolean,
      default: true,
    },
    created_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },

    /**
     * The head of department who took this seller on.
     *
     * Set only on a DSR a head registered under their own department,
     * and it is what makes their selling count towards that head's
     * target. Deliberately separate from created_by, which only says
     * whose hands typed the account in: the CEO creating a rep for
     * somebody else must not quietly hand the CEO a target.
     *
     * Empty on everybody else, including a field agent the CEO took on
     * directly — whose sales therefore build nobody's target, which is
     * the same rule as before and still the safe default.
     */
    registered_by: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    last_login: {
      type: Date,
    },
    last_ip: {
      type: String,
    },
    avatar_url: {
      type: String,
    },
    /**
     * Product categories a Manager has been put in charge of by the CEO or
     * Super Admin. A Manager may add new products to these categories, and the
     * Products page shows them nothing outside this list.
     *
     * Empty means no product-management rights at all — not "everything", so
     * an unassigned Manager cannot quietly gain access to the whole catalogue.
     * Ignored for Super Admin, CEO and Sales.
     */
    assigned_categories: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Category',
      },
    ],
    /**
     * The departments a Head of Department runs: 'solar', 'networking',
     * 'electrical' — the same keys the rest of the system sorts stock by,
     * so a head sees exactly what Business Lines counts.
     *
     * More than one, because a small shop's head of solar is often also
     * the head of electricals. Empty means they run nothing yet, which is
     * a head who can see no stock rather than one who can see all of it.
     */
    departments: [{ type: String, trim: true, lowercase: true }],

    /**
     * Also goes out on the road with a dispatch sheet.
     *
     * A duty rather than a rank, so it is a flag and not a role: a head of
     * department who spends Tuesday selling in a village keeps their own
     * account and their own screens. The 'Field Agent' role still exists
     * and still means something different — confined to the dispatch
     * screens and nothing else.
     */
    field_duty: { type: Boolean, default: false },

    /**
     * Screens this user has been given access to beyond what their role
     * already opens, as page id -> mode (see backend/config/pageAccess.js).
     * e.g. { products: 'inventory' } lets a Sales user add products and fix
     * stock counts without ever seeing a price.
     *
     * Only ever widens access — a grant cannot remove what the role allows.
     */
    page_access: {
      type: Map,
      of: String,
      default: undefined,
    },
    // ─── Staff badge ────────────────────────────────────────────────────
    // A card with a barcode that signs somebody in at the counter. Sparse
    // and unique: most accounts have none, and no two may share one — a
    // duplicate would sign the wrong person in, and the audit log would name
    // the wrong person for everything they did.
    badge_code: { type: String, trim: true, unique: true, sparse: true },
    badge_active: { type: Boolean, default: true },
    badge_issued_at: { type: Date },
    // Only for the roles that need it. Hashed like a password, and never
    // returned by an ordinary read.
    badge_pin: { type: String, select: false },

  },
  {
    timestamps: true,
  }
);

/**
 * The badge PIN, hashed like the password.
 *
 * Four digits is ten thousand possibilities, which is why it only ever backs
 * up a badge somebody is holding rather than standing on its own — and why
 * it is hashed all the same, so a copy of the database does not hand anyone
 * the PINs.
 */
UserSchema.pre('save', async function hashPin(next) {
  if (!this.isModified('badge_pin') || !this.badge_pin) return next();
  try {
    this.badge_pin = await bcrypt.hash(this.badge_pin, 12);
    next();
  } catch (err) {
    next(err);
  }
});

UserSchema.methods.comparePin = async function comparePin(candidate) {
  if (!this.badge_pin) return false;
  return bcrypt.compare(String(candidate || ''), this.badge_pin);
};

// Hash password before saving
UserSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  try {
    this.password = await bcrypt.hash(this.password, 12);
    next();
  } catch (err) {
    next(err);
  }
});

// Compare password
UserSchema.methods.comparePassword = async function (candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

// Generate JWT
UserSchema.methods.generateJWT = function () {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET environment variable is not set. Add it in Render → Environment.');
  return jwt.sign(
    { id: this._id, username: this.username, email: this.email, role: this.role },
    secret,
    { expiresIn: process.env.JWT_EXPIRE || '24h' }
  );
};

UserSchema.index(
  { email: 1 },
  { unique: true, partialFilterExpression: EMAIL_PARTIAL_FILTER, name: EMAIL_INDEX_NAME },
);

const User = mongoose.model('User', UserSchema);

/**
 * Replace an older email index with the partial one.
 *
 * Changing the schema does not touch an index the database already has, so a
 * deployment that once created a plain or sparse unique index keeps it — and
 * keeps refusing the second user without an email. Run once at startup.
 */
User.ensureEmailIndex = async () => {
  const coll = User.collection;
  const existing = await coll.indexes();
  const emailIndex = existing.find((i) => i.key && i.key.email === 1 && Object.keys(i.key).length === 1);

  const alreadyRight = emailIndex
    && emailIndex.unique
    && JSON.stringify(emailIndex.partialFilterExpression || null) === JSON.stringify(EMAIL_PARTIAL_FILTER);
  if (alreadyRight) return { changed: false };

  if (emailIndex) await coll.dropIndex(emailIndex.name);
  await coll.createIndex(
    { email: 1 },
    { unique: true, partialFilterExpression: EMAIL_PARTIAL_FILTER, name: EMAIL_INDEX_NAME },
  );
  return { changed: true, replaced: emailIndex?.name || null };
};

module.exports = User;

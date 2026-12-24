const Contact = require('../models/Contact');
const Sale = require('../models/Sale');
const { normaliseGhanaPhone } = require('../utils/phone');
const { sweepIntoContacts } = require('../utils/phoneSweep');

const esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Day and month only — a birthday is not an anniversary of the year. */
const birthdaySoon = (birthday, within) => {
  if (!birthday) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const next = new Date(birthday);
  next.setFullYear(today.getFullYear());
  next.setHours(0, 0, 0, 0);
  if (next < today) next.setFullYear(today.getFullYear() + 1);
  const days = Math.round((next - today) / 86400000);
  return days <= within ? days : null;
};

/**
 * GET /api/contacts
 *
 * The shop's contact book. Sorted by who was in most recently, because the
 * question being asked is almost always "who have we seen lately" rather than
 * "who is alphabetically first".
 *
 *   ?q=            name or number
 *   ?sort=spent    biggest spenders first
 *   ?sort=visits   most frequent first
 *   ?birthday=30   only those whose birthday falls inside N days
 *   ?contactable=1 skip the ones who asked not to be messaged
 */
const getContacts = async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

    const filter = {};
    if (q) {
      // A number may be typed any way at all, so search the normalised form
      // when it looks like one and fall back to a plain match when it does not.
      const asPhone = normaliseGhanaPhone(q);
      const rx = new RegExp(esc(q), 'i');
      filter.$or = asPhone
        ? [{ phone: asPhone }, { name: rx }]
        : [{ name: rx }, { phone: rx }];
    }
    if (req.query.contactable === '1') filter.do_not_contact = { $ne: true };

    const sort = req.query.sort === 'spent' ? { total_spent: -1 }
      : req.query.sort === 'visits' ? { visits: -1 }
        : req.query.sort === 'name' ? { name: 1 }
          : { last_seen: -1 };

    let rows = await Contact.find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const total = await Contact.countDocuments(filter);

    // Narrowing to upcoming birthdays is done here rather than in the query:
    // it is a day-and-month comparison that rolls over the end of the year,
    // which mongo cannot express without an aggregation nobody could read.
    const within = Number(req.query.birthday);
    if (Number.isFinite(within) && within > 0) {
      rows = rows
        .map((r) => ({ ...r, birthday_in: birthdaySoon(r.birthday, within) }))
        .filter((r) => r.birthday_in !== null)
        .sort((a, b) => a.birthday_in - b.birthday_in);
    } else {
      rows = rows.map((r) => ({ ...r, birthday_in: birthdaySoon(r.birthday, 366) }));
    }

    return res.status(200).json({
      success: true,
      data: {
        contacts: rows,
        pagination: { total, page, limit, pages: Math.ceil(total / limit) },
      },
    });
  } catch (err) {
    console.error('Get contacts error:', err.stack || err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** GET /api/contacts/summary — what the book holds, for the page header. */
const getContactsSummary = async (req, res) => {
  try {
    const monthAgo = new Date(Date.now() - 30 * 86400000);
    const [total, contactable, recent, withBirthday] = await Promise.all([
      Contact.countDocuments({}),
      Contact.countDocuments({ do_not_contact: { $ne: true } }),
      Contact.countDocuments({ last_seen: { $gte: monthAgo } }),
      Contact.find({ birthday: { $ne: null } }).select('birthday').lean(),
    ]);

    const birthdaysThisMonth = withBirthday
      .filter((c) => birthdaySoon(c.birthday, 30) !== null).length;

    return res.status(200).json({
      success: true,
      data: { total, contactable, recent, birthdays_this_month: birthdaysThisMonth },
    });
  } catch (err) {
    console.error('Contacts summary error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** PUT /api/contacts/:id — a birthday, a note, or "stop texting me". */
const updateContact = async (req, res) => {
  try {
    const contact = await Contact.findById(req.params.id);
    if (!contact) return res.status(404).json({ success: false, message: 'Not in the book.' });

    const { name, birthday, do_not_contact, notes } = req.body;
    if (typeof name === 'string') contact.name = name.trim();
    if (typeof notes === 'string') contact.notes = notes.trim();
    if (typeof do_not_contact === 'boolean') contact.do_not_contact = do_not_contact;
    if (birthday !== undefined) {
      if (!birthday) contact.birthday = undefined;
      else {
        const d = new Date(birthday);
        if (Number.isNaN(d.getTime())) {
          return res.status(400).json({ success: false, message: 'That date did not make sense.' });
        }
        contact.birthday = d;
      }
    }

    await contact.save();
    return res.status(200).json({ success: true, message: 'Saved.', data: contact });
  } catch (err) {
    console.error('Update contact error:', err.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/contacts/backfill
 *
 * Every number already sitting in a past sale, gathered into the book.
 *
 * Without this the list starts empty and only fills from today, so a shop
 * that has been trading for a year has a year of customers it cannot reach.
 * Safe to run more than once: each number lands on the same row.
 */
const backfillContacts = async (req, res) => {
  try {
    /**
     * Every place a number is written down, not just sales.
     *
     * The book used to be built from the till alone, so a man on a
     * twelve-week credit agreement who had never bought over the
     * counter was not in it — his number was in the system the whole
     * time, in a collection nothing read.
     *
     * The same function the nightly job runs. Two copies of this would
     * drift, and one of them would become the one that "works".
     */
    const { added, updated, people, perSource } = await sweepIntoContacts();

    /** What each place contributed, so a source that held nothing can
     *  be told from one that was never asked. */
    const swept = perSource
      .filter((row) => row.rows > 0 || row.error)
      .map((row) => ({
        label: row.label,
        field: `${row.model}.${row.field || row.phone}`,
        rows: row.rows,
        error: row.error,
      }));

    return res.status(200).json({
      success: true,
      message: added || updated
        ? `${added} added, ${updated} updated — ${people} numbers from `
          + `${swept.filter((r) => !r.error).length} places in the system.`
        : 'No phone numbers found anywhere in the system yet.',
      data: { added, updated, people, sources: swept },
    });
  } catch (err) {
    console.error('Backfill contacts error:', err.stack || err.message);
    return res.status(500).json({ success: false, message: `Could not do it: ${err.message}` });
  }
};

/**
 * POST /api/contacts
 *
 * Somebody added to the book by hand.
 *
 * The book fills itself from the till, which covers everyone who has bought
 * something. It does not cover the people the shop wants to keep in touch
 * with anyway — the customer who rang and did not buy yet, the landlord of
 * the site being quoted, the old customer whose number arrived on paper.
 * Those had nowhere to go.
 *
 * Keyed on the normalised number like everything else here, so a person
 * entered by hand and the same person arriving later from a sale are one row
 * and not two.
 */
const createContact = async (req, res) => {
  try {
    const { name, phone, notes, birthday } = req.body;

    const number = normaliseGhanaPhone(phone);
    if (!number) {
      return res.status(400).json({
        success: false,
        message: 'That does not look like a Ghana phone number.',
      });
    }

    const clean = String(name || '').trim();

    let when;
    if (birthday) {
      when = new Date(birthday);
      if (Number.isNaN(when.getTime())) {
        return res.status(400).json({ success: false, message: 'That date did not make sense.' });
      }
    }

    // Already known: keep the row, fill in what is new rather than refusing
    // over a duplicate the person cannot see.
    const existing = await Contact.findOne({ phone: number });
    if (existing) {
      const was = existing.name;
      if (clean) existing.name = clean;
      if (notes !== undefined) existing.notes = String(notes || '').trim();
      if (when) existing.birthday = when;
      await existing.save();
      return res.status(200).json({
        success: true,
        message: clean && clean !== was
          ? `Already in the book — saved as ${clean}.`
          : 'Already in the book.',
        data: existing,
        created: false,
      });
    }

    const contact = await Contact.create({
      phone: number,
      name: clean,
      notes: notes ? String(notes).trim() : undefined,
      birthday: when,
      // Entered by hand, so nothing has been bought and nothing was spent.
      // Left at zero rather than invented, or the spending figures lie.
      visits: 0,
      total_spent: 0,
    });

    return res.status(201).json({
      success: true,
      message: `${clean || number} added to the book.`,
      data: contact,
      created: true,
    });
  } catch (err) {
    console.error('Create contact error:', err.stack || err.message);
    return res.status(500).json({ success: false, message: `Could not save them: ${err.message}` });
  }
};


/**
 * POST /api/contacts/import
 *
 * A list of numbers, pasted in.
 *
 * The book fills itself from the shop's own records, which covers
 * everybody the shop has served. It does not cover a list somebody
 * has on paper or in a spreadsheet — the numbers collected at a
 * roadshow, the old customer book, the WhatsApp group. Those had to
 * be typed in one at a time, which for forty numbers means nobody
 * does it.
 *
 * Accepts whatever shape the list is in. Every one of these is the
 * same subscriber and all of them appear in real lists:
 *
 *     050 276 3209          Kofi Mensah, 0502763209
 *     233 50 276 3209       0502763209 Kofi Mensah
 *     +233-50-276-3209      502763209
 *
 * A line may carry a name beside the number, in either order and
 * separated by a comma, a tab or a dash. Where it does not, the
 * number goes in on its own — a number with no name is still somebody
 * the shop can reach, and refusing it would lose the list.
 *
 * `preview: true` reports what would happen and writes nothing. The
 * screen asks for that first, because a pasted list is somebody
 * else's data and the one thing worse than not importing it is
 * importing it wrong.
 */
const importContacts = async (req, res) => {
  try {
    const text = String(req.body?.text || '');
    const preview = req.body?.preview === true;

    if (!text.trim()) {
      return res.status(400).json({ success: false, message: 'Paste the list of numbers first.' });
    }

    /**
     * One entry per line, but a list pasted out of a spreadsheet cell
     * or a chat often arrives separated by commas or semicolons
     * instead. Split on all of them.
     */
    const lines = text
      .split(/[\r\n;]+/)
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length > 2000) {
      return res.status(400).json({
        success: false,
        message: `That is ${lines.length} lines. Paste 2,000 at a time or fewer.`,
      });
    }

    /**
     * Pull the number out of a line, and call whatever is left the
     * name. The number is found by its digits rather than by its
     * position, so "Kofi, 0244…" and "0244… Kofi" both work.
     */
    /**
     * Every number on a line, and whatever is left over as the name.
     *
     * Every number, not the first: a list pasted out of a spreadsheet
     * often has the same person in two columns — "050 276 3209" beside
     * "233 50 276 3209" — and a row may carry a second number for the
     * same customer. They fold together afterwards, so taking all of
     * them is right either way.
     *
     * The run of digits may contain spaces, brackets, dots and dashes,
     * but NOT tabs or newlines: with \s in the class, a two-column row
     * was swallowed whole as one twenty-one digit number and the whole
     * line was reported unreadable.
     */
    const readLine = (line) => {
      const candidates = line.match(/[+\d][\d ().-]{6,}/g) || [];
      const phones = [];
      let rest = line;
      for (const candidate of candidates) {
        const phone = normaliseGhanaPhone(candidate);
        if (!phone) continue;
        if (!phones.includes(phone)) phones.push(phone);
        rest = rest.replace(candidate, ' ');
      }
      const name = rest
        .replace(/[,;\t|]+/g, ' ')
        .replace(/\s*[-–—]\s*/g, ' ')
        // Punctuation left behind by the number itself. "(059) 844 8695"
        // was leaving the opening bracket as somebody's name.
        .replace(/[()[\]{}+.]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      // A name needs a letter in it. Whatever is left of a bare number
      // after the digits go is punctuation, not a person.
      return { phones, name: /\p{L}/u.test(name) ? name : '' };
    };

    const wanted = new Map();
    const unreadable = [];

    for (const line of lines) {
      const { phones, name } = readLine(line);
      if (phones.length === 0) {
        // Kept and shown back, not silently dropped: a line nobody is
        // told about is a customer quietly missing from the book.
        if (unreadable.length < 50) unreadable.push(line.slice(0, 60));
        continue;
      }
      for (const phone of phones) {
        const existing = wanted.get(phone);
        // The same number twice in one list is one person. The fuller
        // name wins, as everywhere else here.
        if (existing === undefined || name.length > existing.length) wanted.set(phone, name);
      }
    }

    const numbers = [...wanted.keys()];
    const already = numbers.length
      ? await Contact.find({ phone: { $in: numbers } }).select('phone name').lean()
      : [];
    const knownBy = new Map(already.map((c) => [c.phone, c]));

    const toAdd = numbers.filter((p) => !knownBy.has(p));

    /**
     * A number already in the book is not an error and not a
     * duplicate row — it is simply already there. Where the list
     * carries a name and the book has none, the name is worth taking.
     */
    const namesToFill = numbers.filter((p) => {
      const known = knownBy.get(p);
      return known && !String(known.name || '').trim() && wanted.get(p);
    });

    if (preview) {
      return res.status(200).json({
        success: true,
        data: {
          preview: true,
          lines: lines.length,
          found: numbers.length,
          adding: toAdd.length,
          already_there: numbers.length - toAdd.length,
          naming: namesToFill.length,
          unreadable,
          /** A handful, so somebody can see the list was read as
           *  they meant it before any of it is written. */
          sample: toAdd.slice(0, 8).map((p) => ({ phone: p, name: wanted.get(p) || '' })),
        },
      });
    }

    const now = new Date();
    let added = 0;
    for (const phone of toAdd) {
      const name = wanted.get(phone) || '';
      // eslint-disable-next-line no-await-in-loop
      await Contact.findOneAndUpdate(
        { phone },
        {
          $setOnInsert: {
            phone,
            first_seen: now,
            last_seen: now,
            visits: 0,
            total_spent: 0,
            ...(name ? { name } : {}),
          },
        },
        { upsert: true, setDefaultsOnInsert: true }
      );
      added += 1;
    }

    let named = 0;
    for (const phone of namesToFill) {
      // eslint-disable-next-line no-await-in-loop
      await Contact.updateOne({ phone }, { $set: { name: wanted.get(phone) } });
      named += 1;
    }

    const parts = [
      `${added} number${added === 1 ? '' : 's'} added`,
      numbers.length - toAdd.length ? `${numbers.length - toAdd.length} already there` : null,
      named ? `${named} given a name` : null,
      unreadable.length ? `${unreadable.length} could not be read` : null,
    ].filter(Boolean);

    return res.status(200).json({
      success: true,
      message: `${parts.join(', ')}.`,
      data: { added, already_there: numbers.length - toAdd.length, named, unreadable },
    });
  } catch (err) {
    console.error('Import contacts error:', err.stack || err.message);
    return res.status(500).json({ success: false, message: `Could not import: ${err.message}` });
  }
};

module.exports = {
  getContacts, getContactsSummary, createContact, updateContact, backfillContacts,
  importContacts,
};

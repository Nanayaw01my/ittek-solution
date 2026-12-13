const { PHONE_SOURCES } = require('../config/phoneSources');
const { normaliseGhanaPhone } = require('./phone');

/**
 * Gathering every phone number in the system into the contact book.
 *
 * The book filled itself from sales, so the woman who bought a bulb
 * was in it and the man on a twelve-week credit agreement was not. His
 * number was in the system the whole time — in another collection,
 * which nothing read.
 *
 * This walks every place a number is written down (see
 * config/phoneSources.js) and folds them onto one row per person,
 * keyed on the normalised number: 0244…, +233 244… and 244… are one
 * customer, not three.
 */

/** A value that may sit under a dotted path, as guarantors do. */
const at = (row, path) => String(path).split('.').reduce(
  (v, key) => (v === null || v === undefined ? v : v[key]), row
);

/**
 * Only sales carry visits and money.
 *
 * A debt, the sale behind it and the receipt for it are one visit, not
 * three — and counting them separately would tell the shop a customer
 * comes in three times as often as they do.
 */
const sweepPhones = async ({ models = null } = {}) => {
  const load = models || ((name) => require(`../models/${name}`));

  const people = new Map();
  const perSource = [];

  for (const source of PHONE_SOURCES) {
    let Model;
    try {
      Model = typeof load === 'function' ? load(source.model) : models[source.model];
    } catch {
      // A model that is not there is a source that cannot be swept. It
      // must not stop the other twenty.
      perSource.push({ ...source, rows: 0, error: 'model not found' });
      continue;
    }

    const fields = [source.phone, source.name, source.date, source.amount]
      .filter(Boolean).join(' ');

    let rows = [];
    try {
      rows = await Model.find({ [source.phone]: { $nin: [null, ''] } })
        .select(fields)
        .lean();
    } catch (err) {
      perSource.push({ ...source, rows: 0, error: err.message });
      continue;
    }

    let kept = 0;
    for (const row of rows) {
      const phone = normaliseGhanaPhone(at(row, source.phone));
      // Not a number anybody could be rung on, so not worth a row.
      if (!phone) continue;
      kept += 1;

      const name = String(at(row, source.name) || '').trim();
      const when = at(row, source.date) || row.createdAt || null;

      let person = people.get(phone);
      if (!person) {
        person = {
          phone,
          name,
          first_seen: when,
          last_seen: when,
          visits: 0,
          total_spent: 0,
          sources: new Set(),
        };
        people.set(phone, person);
      }

      person.sources.add(source.label);
      // The fullest name wins: a blank never replaces a name.
      if (name.length > (person.name || '').length) person.name = name;
      if (when && (!person.first_seen || when < person.first_seen)) person.first_seen = when;
      if (when && (!person.last_seen || when > person.last_seen)) person.last_seen = when;

      if (source.counts) {
        person.visits += 1;
        person.total_spent += Number(at(row, source.amount)) || 0;
      }
    }

    perSource.push({ model: source.model, label: source.label, field: source.phone, rows: kept });
  }

  return { people, perSource };
};

module.exports = { sweepPhones, at };

/**
 * The sweep, written into the contact book.
 *
 * Shared by the nightly job and the button on the Contact Book screen,
 * so the two cannot drift into doing different things — which is how
 * one of them ends up being the one that "works".
 */
const sweepIntoContacts = async () => {
  const Contact = require('../models/Contact');
  const { people, perSource } = await sweepPhones();

  let added = 0;
  let updated = 0;

  for (const person of people.values()) {
    const existing = await Contact.findOne({ phone: person.phone }).select('_id').lean();
    await Contact.findOneAndUpdate(
      { phone: person.phone },
      {
        $set: {
          // Rewritten rather than added to, so running it twice does
          // not double everybody's visits.
          visits: person.visits,
          total_spent: Number(person.total_spent.toFixed(2)),
          ...(person.last_seen ? { last_seen: person.last_seen } : {}),
          ...(person.name ? { name: person.name } : {}),
        },
        $setOnInsert: {
          phone: person.phone,
          first_seen: person.first_seen || new Date(),
        },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
    if (existing) updated += 1; else added += 1;
  }

  return { added, updated, people: people.size, perSource };
};

module.exports.sweepIntoContacts = sweepIntoContacts;

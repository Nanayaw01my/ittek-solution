const mongoose = require('mongoose');

/**
 * A Dan & Dor app product sale that has been put on a field sheet here, and
 * which of its payments have been added. So a sale or a payment from the app
 * is never applied twice, however often the link runs.
 */
const AppFieldSaleSchema = new mongoose.Schema(
  {
    app_sale_id: { type: String, required: true, unique: true },
    app_sale_no: { type: String },
    dispatch_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Dispatch' },
    sale_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Sale' },
    debt_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Debt', default: null },
    user_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    applied_payment_ids: [{ type: String }],
  },
  { timestamps: true }
);

module.exports = mongoose.model('AppFieldSale', AppFieldSaleSchema);

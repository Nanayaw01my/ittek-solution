import api from './axios'

/**
 * The one-page decision screen: the headline figures for a period, the
 * lines of goods that need attention, what each one is costing or
 * earning, and six months of money in against money out.
 */
export const getExecutive = (params) => api.get('/financial/executive', { params })

/** Every expense heading for one month, with its budget and what was spent. */
export const getBudgets = (params) => api.get('/financial/budgets', { params })

/** Set or clear one heading's budget for one month. Owners only. */
export const setBudget = (body) => api.put('/financial/budgets', body)

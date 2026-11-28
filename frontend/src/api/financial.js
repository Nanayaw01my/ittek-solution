import api from './axios'

/**
 * The one-page decision screen: the headline figures for a period, the
 * lines of goods that need attention, what each one is costing or
 * earning, and six months of money in against money out.
 */
export const getExecutive = (params) => api.get('/financial/executive', { params })

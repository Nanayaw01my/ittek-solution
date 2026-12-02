import api from './axios'

export const getDispatches = (params) => api.get('/dispatches', { params })

/**
 * The same sheets, gathered under the person holding them.
 *
 * Totalled across every open sheet on the server, not across one page of
 * them — an agent whose fourth sheet fell onto page two would otherwise
 * read as carrying less than they are.
 */
export const getDispatchesByAgent = () => api.get('/dispatches/by-agent')

/** Who a sheet can be issued to. Shop staff only. */
export const getFieldAgents = () => api.get('/dispatches/agents')

/**
 * Traders, stall holders and other shops that sell for us and have no
 * login — the plain names used on past sheets, offered as suggestions.
 */
export const getOutsideSellers = () => api.get('/dispatches/outside-sellers')
/** The Dan & Dor app link: last pull of app sales, and what is waiting. */
export const getFieldLinkStatus = () => api.get('/field-link/status')
export const runFieldLinkSync = () => api.post('/field-link/sync')
/** Dan & Dor DSRs with their Staff IDs, from the phone app. */
export const getDandorStaff = () => api.get('/dispatches/dandor-staff')
export const getDispatch = (id) => api.get(`/dispatches/${id}`)
export const createDispatch = (data) => api.post('/dispatches', data)
export const returnDispatchItems = (id, data) => api.put(`/dispatches/${id}/return`, data)
/** Take the money for what the agent sold on the field. Writes a real sale. */
export const payDispatchItems = (id, data) => api.post(`/dispatches/${id}/pay`, data)
export const closeDispatch = (id) => api.put(`/dispatches/${id}/close`)
export const deleteDispatch = (id) => api.delete(`/dispatches/${id}`)

/** The sheet the agent carries out. Blob, so it can be opened in a new tab. */
export const getDispatchSheet = (id) =>
  api.get(`/dispatches/${id}/sheet`, { responseType: 'blob' })

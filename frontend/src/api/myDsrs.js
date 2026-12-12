import api from './axios'

/** The sellers this head of department has taken on. */
export const getMyDsrs = () => api.get('/my-dsrs')

/** Take a seller on. The role and department are decided on the server. */
export const addMyDsr = (body) => api.post('/my-dsrs', body)

/** Turn one off or back on, or give them a new password. */
export const updateMyDsr = (id, body) => api.put(`/my-dsrs/${id}`, body)

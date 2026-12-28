import { endWhenStalled } from '@/utils/endWhenStalled'

export default function ({ $axios, store }) {
  $axios.onRequest((config) => {
    if ((config.method || 'get').toLowerCase() === 'get') config.stopStallTimer = endWhenStalled(config)
    console.log('[Axios] Making request to ' + config.url)
    if (config.url.startsWith('http:') || config.url.startsWith('https:') || config.url.startsWith('capacitor:')) {
      return
    }

    const bearerToken = store.getters['user/getToken']
    if (bearerToken) {
      config.headers.common['Authorization'] = `Bearer ${bearerToken}`
    } else {
      console.warn('[Axios] No Bearer Token for request')
    }

    const serverUrl = store.getters['user/getServerAddress']
    if (serverUrl) {
      config.url = `${serverUrl}${config.url}`
      // Remember which server the request is for, the user may switch before the response arrives
      config.serverConnectionConfig = store.state.user.serverConnectionConfig
    }
    console.log('[Axios] Request out', config.url)
  })

  $axios.onResponse((response) => {
    response.config.stopStallTimer?.()
  })

  $axios.onError(async (error) => {
    const originalRequest = error.config
    originalRequest?.stopStallTimer?.()
    const code = parseInt(error.response && error.response.status)
    const message = error.response ? error.response.data || 'Unknown Error' : 'Unknown Error'

    console.error('Axios error', code, message)

    // Handle 401 Unauthorized (token expired)
    if (code === 401 && !originalRequest._retry && originalRequest.serverConnectionConfig) {
      originalRequest._retry = true

      let newAccessToken = null
      try {
        // If the server refuses, only the request fails here. The next request through nativeHttp then signs out
        newAccessToken = await store.$nativeHttp.renewLogin(originalRequest.serverConnectionConfig, false)
      } catch (refreshError) {
        console.error('Token refresh failed:', refreshError)
        return Promise.reject(error)
      }

      // Retry the original request with the new token
      if (!originalRequest.headers) {
        originalRequest.headers = {}
      }
      originalRequest.headers['Authorization'] = `Bearer ${newAccessToken}`
      return $axios(originalRequest)
    }

    return Promise.reject(error)
  })
}

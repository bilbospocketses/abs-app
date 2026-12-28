import { Capacitor, CapacitorHttp } from '@capacitor/core'

// Android waits forever without a limit. It counts for each wait, so a long answer that goes on is not cut off.
// iOS would take it for the whole request, and has a limit of its own.
const READ_TIMEOUT = 60000

export default function ({ store, $db, $socket }, inject) {
  const nativeHttp = {
    /**
     * The config object of the server being signed in to. A newer sign-in replaces it and signing out clears it,
     * so a sign-in whose config is no longer here was overtaken and must not finish
     */
    signingInTo: null,

    /** Ends a sign-in that has finished or failed, unless a newer one has replaced it */
    endSignIn(serverConnectionConfig) {
      if (this.signingInTo === serverConnectionConfig) this.signingInTo = null
    },

    /** The connect page can open without a sign-out, then the old server stays current until the new one is signed in to */
    isSigningInToOther(serverConnectionConfigId) {
      return !!this.signingInTo && this.signingInTo.id !== serverConnectionConfigId
    },

    async request(method, _url, data, options = {}) {
      // When authorizing before a config is set, server config gets passed in as an option
      const passedInConfig = options.serverConnectionConfig
      let serverConnectionConfig = passedInConfig || store.state.user.serverConnectionConfig
      delete options.serverConnectionConfig

      let url = _url
      let headers = {}
      if (!url.startsWith('http') && !url.startsWith('capacitor')) {
        const bearerToken = store.getters['user/getToken']
        if (bearerToken) {
          headers['Authorization'] = `Bearer ${bearerToken}`
        } else {
          console.warn('[nativeHttp] No Bearer Token for request')
        }
        if (serverConnectionConfig?.address) {
          url = `${serverConnectionConfig.address}${url}`
        }
      }
      if (data) {
        headers['Content-Type'] = 'application/json'
      }
      if (options.headers) {
        headers = { ...headers, ...options.headers }
        delete options.headers
      }
      if (method === 'GET' && Capacitor.getPlatform() === 'android') {
        options = { readTimeout: READ_TIMEOUT, ...options }
      }
      console.log(`[nativeHttp] Making ${method} request to ${url}`)

      return CapacitorHttp.request({
        method,
        url,
        data,
        headers,
        ...options
      }).then((res) => {
        if (res.status === 401) {
          console.error(`[nativeHttp] 401 status for url "${url}"`)
          // Handle refresh token automatically
          return this.handleTokenRefresh(method, url, data, headers, options, serverConnectionConfig, passedInConfig)
        }
        if (res.status >= 400) {
          console.error(`[nativeHttp] ${res.status} status for url "${url}"`)
          const message = typeof res.data === 'string' ? res.data : `HTTP ${res.status}`
          throw new Error(message)
        }
        return res.data
      })
    },

    /**
     * Handles token refresh when a 401 Unauthorized response is received
     * @param {string} method - HTTP method
     * @param {string} url - Full URL
     * @param {*} data - Request data
     * @param {Object} headers - Request headers
     * @param {Object} options - Additional options
     * @param {{ id: string, address: string, version: string }} serverConnectionConfig
     * @param {Object} [passedInConfig] - Set if the config was passed in as an option, gets the new token
     * @returns {Promise} - Promise that resolves with the response data
     */
    async handleTokenRefresh(method, url, data, headers, options, serverConnectionConfig, passedInConfig) {
      const accessToken = await this.renewLogin(serverConnectionConfig)

      // A sign-in saves the config it passed in, so that one needs the new token. The store's own config is never changed here
      if (passedInConfig) passedInConfig.token = accessToken

      // Retry the original request with the new token
      console.log('[nativeHttp] Retrying original request with new token...')
      const retryResponse = await CapacitorHttp.request({
        method,
        url,
        data,
        headers: {
          ...headers,
          Authorization: `Bearer ${accessToken}`
        },
        ...options
      })

      if (retryResponse.status >= 400) {
        console.error(`[nativeHttp] Retry request failed with status ${retryResponse.status}`)
        const message = typeof retryResponse.data === 'string' ? retryResponse.data : `HTTP ${retryResponse.status}`
        throw new Error(message)
      }

      return retryResponse.data
    },

    /** The renewals that are running, by server connection config id */
    renewals: {},

    /**
     * Renews the login of one server. Callers at the same time share one renewal, a server may accept a refresh token only once
     * @param {{ id: string, address: string, version: string }} serverConnectionConfig
     * @param {boolean} [signOutIfRefused] - Whether to sign out from that server if it refuses the refresh token
     * @returns {Promise<string>} - Promise that resolves with the new access token, rejects if the login was not renewed
     */
    async renewLogin(serverConnectionConfig, signOutIfRefused = true) {
      const id = serverConnectionConfig?.id
      if (!id) {
        console.error('[nativeHttp] No server connection config ID available for token refresh')
        throw new Error('No server connection available')
      }

      if (!this.renewals[id]) {
        const signOutConfigs = []
        const promise = this.renewSharedLogin(serverConnectionConfig, signOutConfigs).finally(() => {
          delete this.renewals[id]
        })
        this.renewals[id] = { promise, signOutConfigs }
      }
      if (signOutIfRefused) this.renewals[id].signOutConfigs.push(serverConnectionConfig)
      return this.renewals[id].promise
    },

    /**
     * @param {{ id: string, address: string, version: string }} serverConnectionConfig
     * @param {Object[]} signOutConfigs - Configs of the callers that want to sign out if the server refuses, more may join while this runs
     * @returns {Promise<string>} - Promise that resolves with the new access token
     */
    async renewSharedLogin(serverConnectionConfig, signOutConfigs) {
      console.log('[nativeHttp] Attempting to refresh token...')

      // Get refresh token from secure storage
      const refreshToken = await $db.getRefreshToken(serverConnectionConfig.id)
      if (!refreshToken) {
        console.error('[nativeHttp] No refresh token available')
        if (signOutConfigs.length) await this.handleRefreshFailure(serverConnectionConfig.id, signOutConfigs)
        throw new Error('No refresh token available')
      }

      const newTokens = await this.refreshAccessToken(refreshToken, serverConnectionConfig.address)
      if (!newTokens) {
        // A renewal by the native app or a new sign-in may have replaced the refused refresh token in the meantime, then use that login
        const savedRefreshToken = await $db.getRefreshToken(serverConnectionConfig.id)
        if (savedRefreshToken && savedRefreshToken !== refreshToken) {
          const deviceData = await $db.getDeviceData()
          const savedConfig = deviceData.serverConnectionConfigs.find((scc) => scc.id === serverConnectionConfig.id)
          if (savedConfig?.token) return savedConfig.token
          throw new Error('Failed to refresh access token')
        }

        if (signOutConfigs.length) await this.handleRefreshFailure(serverConnectionConfig.id, signOutConfigs)
        throw new Error('Failed to refresh access token')
      }

      await this.updateTokens(newTokens, serverConnectionConfig)
      return newTokens.accessToken
    },

    /**
     * Refreshes the access token using the refresh token
     * @param {string} refreshToken - The refresh token
     * @param {string} serverAddress - The server address
     * @returns {Promise<Object|null>} - Promise that resolves with new tokens, or null if the server refused the refresh token. Rejects on any other failure
     */
    async refreshAccessToken(refreshToken, serverAddress) {
      try {
        if (!serverAddress) {
          throw new Error('No server address available')
        }

        console.log('[nativeHttp] Refreshing access token...')

        const response = await CapacitorHttp.post({
          url: `${serverAddress}/auth/refresh`,
          headers: {
            'Content-Type': 'application/json',
            'x-refresh-token': refreshToken
          },
          data: {},
          // The renewal stays on the saved server
          disableRedirects: true,
          // Every request to this server waits for the renewal, so it must end. iOS only uses connectTimeout, for the whole wait
          connectTimeout: 30000,
          readTimeout: 30000
        })

        if (response.status === 401 || response.status === 403) {
          console.error('[nativeHttp] Server refused the refresh token:', response.status)
          return null
        }
        if (response.status !== 200) {
          throw new Error(`HTTP ${response.status}`)
        }

        const userResponseData = response.data
        if (!userResponseData?.user?.accessToken) {
          throw new Error('No access token in refresh response')
        }

        console.log('[nativeHttp] Successfully refreshed access token')
        return {
          accessToken: userResponseData.user.accessToken,
          // Refresh token gets returned when refresh token is sent in x-refresh-token header
          refreshToken: userResponseData.user.refreshToken
        }
      } catch (error) {
        console.error('[nativeHttp] Failed to refresh access token:', error)
        throw new Error('Failed to refresh access token')
      }
    },

    /**
     * Saves the new tokens for their own server, and updates the store and socket if that server is the current one
     * @param {Object} tokens - Object containing accessToken and refreshToken
     * @param {{ id: string, address: string, version: string }} serverConnectionConfig
     * @returns {Promise} - Promise that resolves when tokens are updated
     */
    async updateTokens(tokens, serverConnectionConfig) {
      try {
        // Persists refresh token in secure storage
        await $db.updateServerConnectionTokens(serverConnectionConfig.id, tokens)
      } catch (error) {
        // The new access token still works
        console.error('[nativeHttp] Failed to save tokens:', error)
      }

      // The user may have switched servers or signed out since the request was made
      const currentConfig = store.state.user.serverConnectionConfig
      if (currentConfig?.id !== serverConnectionConfig.id) return

      store.commit('user/setAccessToken', tokens.accessToken)
      // A new object, the old one is no longer part of the store
      store.commit('user/setServerConnectionConfig', { ...currentConfig, token: tokens.accessToken })

      // Re-authenticate socket if necessary
      if ($socket?.connected && !$socket.isAuthenticated) {
        $socket.sendAuthenticate()
      } else if (!$socket) {
        console.warn('[nativeHttp] Socket not available, cannot re-authenticate')
      }

      console.log('[nativeHttp] Successfully updated tokens in store and secure storage')
    },

    /**
     * Handles a server refusing to renew its login. Signs out only if that server is the current one,
     * or the one being signed in to
     * @param {string} serverConnectionConfigId
     * @param {Object[]} signOutConfigs - Configs of the callers that want to sign out
     * @returns {Promise} - Promise that resolves when logout is complete
     */
    async handleRefreshFailure(serverConnectionConfigId, signOutConfigs) {
      try {
        await $db.clearRefreshToken(serverConnectionConfigId).catch((error) => {
          console.error('[nativeHttp] Failed to clear refresh token:', error)
        })

        // The user may have switched servers or signed out since the request was made
        const currentId = store.getters['user/getServerConnectionConfigId']
        const isActive = currentId ? currentId === serverConnectionConfigId : signOutConfigs.includes(this.signingInTo)
        if (!isActive || this.isSigningInToOther(serverConnectionConfigId)) return

        console.log('[nativeHttp] Handling refresh failure - logging out user')
        await store.dispatch('user/logout')

        // Redirect to login page
        if (window.location.pathname !== '/connect') {
          window.location.href = '/connect?error=refreshTokenFailed&serverConnectionConfigId=' + serverConnectionConfigId
        }
      } catch (error) {
        console.error('[nativeHttp] Failed to handle refresh failure:', error)
      }
    },

    get(url, options = {}) {
      return this.request('GET', url, undefined, options)
    },
    post(url, data, options = {}) {
      return this.request('POST', url, data, options)
    },
    patch(url, data, options = {}) {
      return this.request('PATCH', url, data, options)
    },
    delete(url, options = {}) {
      return this.request('DELETE', url, undefined, options)
    }
  }
  inject('nativeHttp', nativeHttp)
}

package com.audiobookshelf.app.server

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.provider.Settings
import android.util.Base64
import android.util.Log
import com.audiobookshelf.app.data.*
import com.audiobookshelf.app.device.DeviceManager
import com.audiobookshelf.app.media.MediaEventManager
import com.audiobookshelf.app.media.MediaProgressSyncData
import com.audiobookshelf.app.media.SyncResult
import com.audiobookshelf.app.models.User
import com.audiobookshelf.app.BuildConfig
import com.audiobookshelf.app.plugins.AbsLogger
import com.audiobookshelf.app.managers.SecureStorage
import com.fasterxml.jackson.annotation.JsonIgnoreProperties
import com.fasterxml.jackson.core.json.JsonReadFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.internal.EMPTY_REQUEST
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.util.Collections
import java.util.concurrent.TimeUnit

class ApiHandler(var ctx:Context) {
  val tag = "ApiHandler"

  companion object {
    // For sending data back to the Webview frontend
    lateinit var absDatabaseNotifyListeners:(String, JSObject) -> Unit

    fun checkAbsDatabaseNotifyListenersInitted():Boolean {
      return ::absDatabaseNotifyListeners.isInitialized
    }

    /** A renewal that is running, and who waits for it */
    private class Renewal(var signOutIfRefused: Boolean, val waiting: MutableList<(RefreshResult) -> Unit>)

    // By server connection config id, for every ApiHandler of the app. Only touch it while holding its lock
    private val renewals = mutableMapOf<String, Renewal>()

    /** Runs [action] now, or as soon as the renewal for that server has ended */
    fun afterRenewal(serverConnectionConfigId: String, action: () -> Unit) {
      synchronized(renewals) {
        renewals[serverConnectionConfigId]?.let {
          it.waiting.add { action() }
          return
        }
      }
      action()
    }
  }

  private var defaultClient = OkHttpClient()
  private var pingClient = OkHttpClient.Builder().callTimeout(3, TimeUnit.SECONDS).build()
  private var jacksonMapper = jacksonObjectMapper().enable(JsonReadFeature.ALLOW_UNESCAPED_CONTROL_CHARS.mappedFeature())
  private var secureStorage = SecureStorage(ctx)

  data class LocalSessionsSyncRequestPayload(val sessions:List<PlaybackSession>, val deviceInfo:DeviceInfo)
  @JsonIgnoreProperties(ignoreUnknown = true)
  data class LocalSessionSyncResult(val id:String, val success:Boolean, val progressSynced:Boolean?, val error:String?)
  data class LocalSessionsSyncResponsePayload(val results:List<LocalSessionSyncResult>)

  private fun getRequest(endpoint:String, httpClient:OkHttpClient?, config:ServerConnectionConfig?, cb: (JSObject) -> Unit) {
    val server = config ?: DeviceManager.serverConnectionConfig
    val serverId = server?.id ?: ""
    val address = server?.address ?: ""
    val token = server?.token ?: ""

    try {
      val request = Request.Builder()
        .url("${address}$endpoint").addHeader("Authorization", "Bearer $token")
        .build()
      makeRequest(request, serverId, httpClient, cb)
    } catch(e: Exception) {
      e.printStackTrace()
      val jsobj = JSObject()
      jsobj.put("error", "Request failed: ${e.message}")
      answer(cb, jsobj)
    }
  }

  /** OkHttp repeats a request by itself if a connection breaks, also after the server has read it. Not with this body. */
  private class SendOnce(private val body: RequestBody) : RequestBody() {
    override fun contentType() = body.contentType()
    override fun contentLength() = body.contentLength()
    override fun writeTo(sink: okio.BufferedSink) = body.writeTo(sink)
    override fun isOneShot() = true
  }

  // Keeps no connection, so such a request always gets a new one. The server closes an unused connection after
  // 5 seconds, OkHttp only checks for that after 10, and what is lost in between may not be repeated.
  // A client of its own, because emptying the shared pool closes connections on the calling thread. Over https that
  // writes to the network, and Android ends an app that does so on the main thread, where the syncs start.
  // The 0 closes each connection once it is unused. With a very short time instead, OkHttp would look for unused
  // ones without a pause while a sync waits for its answer
  private val sendOnceClient = defaultClient.newBuilder().connectionPool(ConnectionPool(0, 5, TimeUnit.MINUTES)).build()

  private fun postRequest(endpoint:String, payload: JSObject?, config:ServerConnectionConfig?, once: Boolean = false, cb: (JSObject) -> Unit) {
    val server = config ?: DeviceManager.serverConnectionConfig
    val serverId = server?.id ?: ""
    val address = server?.address ?: ""
    val token = server?.token ?: ""
    val mediaType = "application/json; charset=utf-8".toMediaType()
    val requestBody = payload?.toString()?.toRequestBody(mediaType) ?: EMPTY_REQUEST
    val requestUrl = "${address}$endpoint"
    Log.d(tag, "postRequest to $requestUrl")
    try {
      val request = Request.Builder().post(if (once) SendOnce(requestBody) else requestBody)
        .url(requestUrl).addHeader("Authorization", "Bearer ${token}")
        .build()
      makeRequest(request, serverId, if (once) sendOnceClient else null, cb)
    } catch(e: Exception) {
      e.printStackTrace()
      val jsobj = JSObject()
      jsobj.put("error", "Request failed: ${e.message}")
      answer(cb, jsobj)
    }
  }

  private fun patchRequest(endpoint:String, payload: JSObject, config:ServerConnectionConfig? = null, cb: (JSObject) -> Unit) {
    val mediaType = "application/json; charset=utf-8".toMediaType()
    val requestBody = payload.toString().toRequestBody(mediaType)
    val server = config ?: DeviceManager.serverConnectionConfig
    val serverId = server?.id ?: ""
    try {
      val request = Request.Builder().patch(requestBody)
        .url("${server?.address ?: ""}$endpoint").addHeader("Authorization", "Bearer ${server?.token ?: ""}")
        .build()
      makeRequest(request, serverId, null, cb)
    } catch(e: Exception) {
      e.printStackTrace()
      val jsobj = JSObject()
      jsobj.put("error", "Request failed: ${e.message}")
      answer(cb, jsobj)
    }
  }

  /**
   * An error has "notReceived" only if the server surely did not act on the request, and "status" only if the server
   * answered with an error status. A 401 has none if the login could not be renewed
   * @param serverId The server connection config the request was made for
   */
  private fun makeRequest(request:Request, serverId:String, httpClient:OkHttpClient?, cb: (JSObject) -> Unit) {
    var wentOut = false // there was a connection, so the server may have the request, whatever comes next
    val client = (httpClient ?: defaultClient).newBuilder().addNetworkInterceptor { wentOut = true; it.proceed(it.request()) }.build()

    client.newCall(request).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        Log.d(tag, "FAILURE TO CONNECT")
        e.printStackTrace()

        val jsobj = JSObject()
        if (!wentOut) jsobj.put("notReceived", true)
        jsobj.put("error", "Failed to connect")
        answer(cb, jsobj)
      }

      override fun onResponse(call: Call, response: Response) {
        response.use {
          if (it.code == 401) {
            // Handle 401 Unauthorized by attempting token refresh
            AbsLogger.info(tag, "makeRequest: 401 Unauthorized for request to \"${request.url}\" - attempt token refresh")
            handleTokenRefresh(request, serverId, httpClient, cb)
            return
          }

          if (!it.isSuccessful) {
            val jsobj = JSObject()
            if (it.code < 500) jsobj.put("notReceived", true) // from 500 on it can come from a proxy, or after the server has counted it
            jsobj.put("status", it.code)
            jsobj.put("error", "Unexpected code $response")
            answer(cb, jsobj)
            return
          }

          answer(cb, readAnswer(it))
        }
      }
    })
  }

  /** Gives an answer, once. A receiver that fails is only logged: it must not get a second answer or end the app. */
  private fun <T> answer(receiver: (T) -> Unit, value: T) {
    try {
      receiver(value)
    } catch (e: Exception) {
      Log.e(tag, "The receiver of an answer failed", e)
      AbsLogger.error(tag, "The receiver of an answer failed (error: ${e.message})")
    }
  }

  /** What a good answer holds, or an error if the connection broke off in it or it is no JSON. */
  private fun readAnswer(response: Response): JSObject {
    var bodyString = ""
    return try {
      bodyString = response.body!!.string()
      if (bodyString == "OK") {
        JSObject()
      } else if (bodyString.startsWith("[")) {
        val jsonObj = JSObject()
        jsonObj.put("value", JSArray(bodyString))
        jsonObj
      } else {
        JSObject(bodyString)
      }
    } catch (e: IOException) {
      Log.e(tag, "Connection lost while reading the answer", e)
      val jsobj = JSObject()
      jsobj.put("error", "Connection lost")
      jsobj
    } catch (je: JSONException) {
      // Not the answer itself, nor the message, which holds it too: there can be a login in it
      Log.e(tag, "Invalid JSON response of ${bodyString.length} characters")
      val jsobj = JSObject()
      jsobj.put("error", "Invalid response body")
      jsobj
    }
  }

  // The functions below read an answer with these. If they threw, whoever waits would never hear of it

  private inline fun <reified T> readOrNull(answer: JSObject): T? {
    return try {
      jacksonMapper.readValue<T>(answer.toString())
    } catch (e: Exception) {
      Log.e(tag, "Unexpected answer", e)
      null
    }
  }

  /** The list under the first of the keys that the answer has, null if there is none or it cannot be read. */
  private inline fun <reified T> readItems(answer: JSObject, vararg keys: String): MutableList<T>? {
    return readEach(answer, *keys) { jacksonMapper.readValue<T>(it.toString()) }
  }

  // Not a default value of readItems: the compiler does not put the real type for T there, and reading would fail
  private inline fun <T> readEach(answer: JSObject, vararg keys: String, read: (Any) -> T): MutableList<T>? {
    return try {
      val array = answer.getJSONArray(keys.firstOrNull { answer.has(it) } ?: keys.last())
      val items = mutableListOf<T>()
      for (i in 0 until array.length()) items.add(read(array.get(i)))
      items
    } catch (e: Exception) {
      Log.e(tag, "No ${keys.last()} in the answer", e)
      null
    }
  }

  /**
   * Handles token refresh when a 401 Unauthorized response is received
   * This function will:
   * 1. Get the refresh token from secure storage for the server the request was made for
   * 2. Make a request to /auth/refresh endpoint with the refresh token
   * 3. Update the stored tokens with the new access token
   * 4. Retry the original request with the new access token
   * 5. If refresh fails, fail the request ([refreshAuthTokens] owns clearing the session)
   *
   * @param originalRequest The original request that failed with 401
   * @param serverConnectionConfigId The server connection config the request was made for
   * @param httpClient The HTTP client to use for the request
   * @param callback The callback to return the response
   */
  private fun handleTokenRefresh(originalRequest: Request, serverConnectionConfigId: String, httpClient: OkHttpClient?, callback: (JSObject) -> Unit) {
    if (serverConnectionConfigId.isEmpty()) {
      answer(callback, JSObject().put("error", "No server connection available"))
      return
    }
    refreshAuthTokens(serverConnectionConfigId, httpClient) { result ->
      if (result is RefreshResult.Success) {
        retryOriginalRequest(originalRequest, result.accessToken, httpClient, callback)
      } else {
        answer(callback, JSObject().put("error", "Authentication failed - login again"))
      }
    }
  }

  sealed interface RefreshResult {
    data class Success(val accessToken: String) : RefreshResult

    /** The server rejected the refresh token. The session has already been cleared, unless the caller did not want that. */
    data object Rejected : RefreshResult

    /** The refresh could not be completed. Credentials are untouched and the caller may retry. */
    data object Transient : RefreshResult
  }

  /**
   * Refreshes tokens for a specific saved server, including downloads queued while another server is active.
   * Callers at the same time share one renewal, a server may accept a refresh token only once.
   *
   * @param signOutIfRefused Whether to sign out from that server if it refuses the refresh token. One of the callers is enough
   */
  fun refreshAuthTokens(
          serverConnectionConfigId: String,
          httpClient: OkHttpClient? = null,
          signOutIfRefused: Boolean = true,
          onResult: (RefreshResult) -> Unit
  ) {
    synchronized(renewals) {
      val running = renewals[serverConnectionConfigId]
      if (running != null) {
        running.signOutIfRefused = running.signOutIfRefused || signOutIfRefused
        running.waiting.add(onResult)
        return
      }
      renewals[serverConnectionConfigId] = Renewal(signOutIfRefused, mutableListOf(onResult))
    }
    try {
      renewSharedLogin(serverConnectionConfigId, httpClient) { endRenewal(serverConnectionConfigId, it) }
    } catch (e: Exception) {
      AbsLogger.error(tag, "Could not renew the login for $serverConnectionConfigId: ${e.message}")
      endRenewal(serverConnectionConfigId, RefreshResult.Transient)
    }
  }

  /** Signs out if the server refused and a caller wants that, then tells all callers. Only the first call for a renewal counts. */
  private fun endRenewal(serverConnectionConfigId: String, result: RefreshResult) {
    val renewal = synchronized(renewals) { renewals.remove(serverConnectionConfigId) } ?: return
    if (result is RefreshResult.Rejected && renewal.signOutIfRefused) handleRefreshRejected(serverConnectionConfigId)
    renewal.waiting.forEach {
      try {
        it(result)
      } catch (e: Exception) {
        AbsLogger.error(tag, "A caller failed after the renewal for $serverConnectionConfigId: ${e.message}")
      }
    }
  }

  private fun renewSharedLogin(serverConnectionConfigId: String, httpClient: OkHttpClient?, onResult: (RefreshResult) -> Unit) {
    val config = DeviceManager.getServerConnectionConfig(serverConnectionConfigId)
    val refreshToken = secureStorage.getRefreshToken(serverConnectionConfigId)
    if (config == null || refreshToken.isNullOrEmpty()) {
      AbsLogger.error(tag, "No refresh token or server configuration for $serverConnectionConfigId")
      answer(onResult, RefreshResult.Rejected)
      return
    }
    val request = try {
      Request.Builder()
              .url("${config.address}/auth/refresh")
              .addHeader("x-refresh-token", refreshToken)
              .addHeader("Content-Type", "application/json")
              .post(EMPTY_REQUEST)
              .build()
    } catch (e: Exception) {
      // Not the message: it can hold the refresh token
      AbsLogger.error(tag, "Could not create refresh request for ${config.name}: ${e.javaClass.simpleName}")
      answer(onResult, RefreshResult.Transient)
      return
    }
    // The renewal stays on the saved host, and on https if the server is saved with https
    val client = httpClient ?: defaultClient
    val clientBuilder = client.newBuilder()
    // Others wait for it, so it has to end
    if (client.callTimeoutMillis == 0) clientBuilder.callTimeout(60, TimeUnit.SECONDS)
    clientBuilder.addNetworkInterceptor { chain ->
      if (chain.request().url.host != request.url.host) throw IOException("The server redirected to another host")
      chain.proceed(chain.request())
    }
    if (request.isHttps) clientBuilder.followSslRedirects(false)
    clientBuilder.build().newCall(request).enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) {
        AbsLogger.error(tag, "Token refresh failed for ${config.name}: ${e.message}")
        answer(onResult, RefreshResult.Transient)
      }

      override fun onResponse(call: Call, response: Response) {
        response.use {
          if (!it.isSuccessful) {
            AbsLogger.error(tag, "Token refresh returned ${it.code} for ${config.name}")
            if (it.code != 401 && it.code != 403) {
              answer(onResult, RefreshResult.Transient)
              return
            }
            // Another renewal or a new sign-in may have replaced the refused refresh token in the meantime, then use that login
            val savedRefreshToken = secureStorage.getRefreshToken(serverConnectionConfigId)
            if (!savedRefreshToken.isNullOrEmpty() && savedRefreshToken != refreshToken) {
              val savedToken = DeviceManager.getServerConnectionConfig(serverConnectionConfigId)?.token
              answer(onResult, if (savedToken.isNullOrEmpty()) RefreshResult.Transient else RefreshResult.Success(savedToken))
              return
            }
            answer(onResult, RefreshResult.Rejected)
            return
          }
          var answerLength = 0
          val result = try {
            val bodyString = it.body!!.string()
            answerLength = bodyString.length
            val user = JSONObject(bodyString).optJSONObject("user")
            val accessToken = user?.optString("accessToken").orEmpty()
            if (accessToken.isEmpty()) {
              AbsLogger.error(tag, "Refresh response had no access token for ${config.name}")
              RefreshResult.Transient
            } else {
              updateTokens(accessToken, user?.optString("refreshToken").orEmpty().ifEmpty { refreshToken }, serverConnectionConfigId)
              RefreshResult.Success(accessToken)
            }
          } catch (e: Exception) {
            // Not the message: it holds the whole answer, and the logins in it
            AbsLogger.error(tag, "Could not parse refresh response for ${config.name}: ${e.javaClass.simpleName}, $answerLength characters")
            RefreshResult.Transient
          }
          answer(onResult, result)
        }
      }
    })
  }

  /**
   * Clears only the server that rejected the refresh token; queued downloads can target a non-active server.
   *
   * Only call this when the server explicitly rejected the refresh token. Transient failures should not log the user out
   */
  private fun handleRefreshRejected(serverConnectionConfigId: String) {
    // Must not throw: callers still have to report the refresh result to an in-flight request or download.
    try {
      secureStorage.removeRefreshToken(serverConnectionConfigId)
      if (DeviceManager.serverConnectionConfigId != serverConnectionConfigId) return
      DeviceManager.serverConnectionConfig = null
      DeviceManager.deviceData.lastServerConnectionConfigId = null
      DeviceManager.dbManager.saveDeviceData(DeviceManager.deviceData)
      if (checkAbsDatabaseNotifyListenersInitted()) {
        absDatabaseNotifyListeners(
                "onTokenRefreshFailure",
                JSObject().put("error", "Token refresh failed").put("serverConnectionConfigId", serverConnectionConfigId))
      }
    } catch (e: Exception) {
      AbsLogger.error(tag, "Could not clear session for $serverConnectionConfigId: ${e.message}")
    }
  }

  /**
   * Updates the stored tokens with new access and refresh tokens
   *
   * @param newAccessToken The new access token
   * @param newRefreshToken The new refresh token (or existing one if not provided)
   */
  private fun updateTokens(newAccessToken: String, newRefreshToken: String, serverConnectionConfigId: String) {
    val serverConnectionConfig = DeviceManager.getServerConnectionConfig(serverConnectionConfigId)
    if (serverConnectionConfig == null) {
      // The server may have been removed since the login was renewed
      AbsLogger.info(tag, "updateTokens: Server $serverConnectionConfigId is no longer saved, so its login is not saved either")
      return
    }
    val serverName = serverConnectionConfig.name
    try {
      // Update the refresh token in secure storage if it's new
      if (newRefreshToken != secureStorage.getRefreshToken(serverConnectionConfigId)) {
        if (secureStorage.storeRefreshToken(serverConnectionConfigId, newRefreshToken)) {
          Log.d(tag, "updateTokens: Updated refresh token in secure storage")
        } else {
          AbsLogger.error(tag, "updateTokens: Could not save the refresh token for server $serverName")
        }
      }

      // The refreshed connection may be queued in the downloader rather than currently active.
      serverConnectionConfig.token = newAccessToken
      DeviceManager.serverConnectionConfig?.takeIf { it.id == serverConnectionConfigId }?.token = newAccessToken
      DeviceManager.dbManager.saveDeviceData(DeviceManager.deviceData)
      Log.d(tag, "updateTokens: Updated access token in server connection config")

      // Send access token to Webview frontend
      if (DeviceManager.serverConnectionConfigId != serverConnectionConfigId) {
        Log.d(tag, "updateTokens: $serverName is not the connected server so the Webview does not need its access token")
      } else if (checkAbsDatabaseNotifyListenersInitted()) {
        val tokenJsObject = JSObject()
        tokenJsObject.put("accessToken", newAccessToken)
        tokenJsObject.put("serverConnectionConfigId", serverConnectionConfigId)
        absDatabaseNotifyListeners("onTokenRefresh", tokenJsObject)
      } else {
        // Can happen if Webview is never run
        Log.i(tag, "AbsDatabaseNotifyListeners is not initialized so cannot send new access token")
      }
      AbsLogger.info(tag, "updateTokens: Successfully refreshed auth tokens for server $serverName")
    } catch (e: Exception) {
      Log.e(tag, "updateTokens: Failed to update tokens", e)
      AbsLogger.error(tag, "updateTokens: Failed to refresh auth tokens for server $serverName (error: ${e.message})")
    }
  }

  /**
   * Retries the original request with the new access token
   *
   * @param originalRequest The original request to retry
   * @param newAccessToken The new access token to use
   * @param httpClient The HTTP client to use
   * @param callback The callback to return the response
   */
  private fun retryOriginalRequest(originalRequest: Request, newAccessToken: String, httpClient: OkHttpClient?, callback: (JSObject) -> Unit) {
    try {
      // Create a new request with the updated authorization header
      val newRequest = originalRequest.newBuilder()
        .removeHeader("Authorization")
        .addHeader("Authorization", "Bearer $newAccessToken")
        .build()

      Log.d(tag, "retryOriginalRequest: Retrying request to ${newRequest.url}")

      // Make the retry request
      val client = httpClient ?: defaultClient
      client.newCall(newRequest).enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) {
          Log.e(tag, "retryOriginalRequest: Failed to retry request", e)
          AbsLogger.error(tag, "retryOriginalRequest: Failed to retry request after token refresh for server ${DeviceManager.serverConnectionConfigString} (error: ${e.message})")
          val errorObj = JSObject()
          errorObj.put("error", "Failed to retry request after token refresh")
          answer(callback, errorObj)
        }

        override fun onResponse(call: Call, response: Response) {
          response.use {
            if (!it.isSuccessful) {
              Log.e(tag, "retryOriginalRequest: Retry request failed with status ${it.code}")
              AbsLogger.error(tag, "retryOriginalRequest: Retry request failed with status ${it.code} for server ${DeviceManager.serverConnectionConfigString}")
              val errorObj = JSObject()
              if (it.code < 500) errorObj.put("notReceived", true)
              errorObj.put("status", it.code)
              errorObj.put("error", "Retry request failed with status ${it.code}")
              answer(callback, errorObj)
              return
            }

            answer(callback, readAnswer(it))
          }
        }
      })

    } catch (e: Exception) {
      Log.e(tag, "retryOriginalRequest: Unexpected error during retry", e)
      AbsLogger.error(tag, "retryOriginalRequest: Unexpected error during retry for server ${DeviceManager.serverConnectionConfigString}")
      val errorObj = JSObject()
      errorObj.put("error", "Failed to retry request")
      answer(callback, errorObj)
    }
  }

  fun getCurrentUser(cb: (User?) -> Unit) {
    getRequest("/api/me", null, null) {
      if (it.has("error")) {
        Log.e(tag, it.getString("error") ?: "getCurrentUser Failed")
        cb(null)
      } else {
        cb(readOrNull<User>(it))
      }
    }
  }

  fun getLibraries(cb: (List<Library>) -> Unit) {
    getRequest("/api/libraries?include=stats", null,null) {
      cb(readItems<Library>(it, "libraries", "value") ?: mutableListOf()) // TODO: Server 2.2.9 changed to "libraries"
    }
  }

  fun getLibraryPersonalized(libraryItemId:String, cb: (List<LibraryShelfType>?) -> Unit) {
    getRequest("/api/libraries/$libraryItemId/personalized", null, null) {
      if (it.has("error")) {
        Log.e(tag, it.getString("error") ?: "getLibraryStats Failed")
        cb(null)
      } else {
        cb(readItems<LibraryShelfType>(it, "value"))
      }
    }
  }

  fun getLibraryItem(libraryItemId:String, cb: (LibraryItem?) -> Unit) {
    getRequest("/api/items/$libraryItemId?expanded=1", null, null) {
      if (it.has("error")) {
        Log.e(tag, it.getString("error") ?: "getLibraryItem Failed")
        cb(null)
      } else {
        cb(readOrNull<LibraryItem>(it))
      }
    }
  }

  fun getLibraryItemWithProgress(libraryItemId:String, episodeId:String?, cb: (LibraryItem?) -> Unit) {
    var requestUrl = "/api/items/$libraryItemId?expanded=1&include=progress"
    if (!episodeId.isNullOrEmpty()) requestUrl += "&episode=$episodeId"
    getRequest(requestUrl, null, null) {
      if (it.has("error")) {
        Log.e(tag, it.getString("error") ?: "getLibraryItemWithProgress Failed")
        cb(null)
      } else {
        val libraryItem = try {
          jacksonMapper.readValue<LibraryItem>(it.toString())
        } catch (e: Exception) {
          Log.e(tag, "getLibraryItemWithProgress: The answer is not a library item", e)
          null
        }
        cb(libraryItem)
      }
    }
  }

  fun getLibraryItems(libraryId:String, cb: (List<LibraryItem>) -> Unit) {
    getRequest("/api/libraries/$libraryId/items?limit=100&minified=1", null, null) {
      cb(readItems<LibraryItem>(it, "results") ?: mutableListOf())
    }
  }

  fun getLibrarySeries(libraryId:String, cb: (List<LibrarySeriesItem>) -> Unit) {
    Log.d(tag, "Getting series")
    getRequest("/api/libraries/$libraryId/series?minified=1&sort=name&limit=10000", null, null) {
      cb(readItems<LibrarySeriesItem>(it, "results") ?: mutableListOf())
    }
  }

  fun getLibrarySeriesItems(libraryId:String, seriesId:String, cb: (List<LibraryItem>) -> Unit) {
    Log.d(tag, "Getting items for series")
    val seriesIdBase64 = Base64.encodeToString(seriesId.toByteArray(), Base64.DEFAULT)
    getRequest("/api/libraries/$libraryId/items?minified=1&sort=media.metadata.title&filter=series.${seriesIdBase64}&limit=1000", null, null) {
      cb(readItems<LibraryItem>(it, "results") ?: mutableListOf())
    }
  }

  fun getLibraryAuthors(libraryId:String, cb: (List<LibraryAuthorItem>) -> Unit) {
    Log.d(tag, "Getting series")
    getRequest("/api/libraries/$libraryId/authors", null, null) {
      cb(readItems<LibraryAuthorItem>(it, "authors") ?: mutableListOf())
    }
  }

  fun getLibraryItemsFromAuthor(libraryId:String, authorId:String, cb: (List<LibraryItem>) -> Unit) {
    Log.d(tag, "Getting author items")
    val authorIdBase64 = Base64.encodeToString(authorId.toByteArray(), Base64.DEFAULT)
    getRequest("/api/libraries/$libraryId/items?limit=1000&minified=1&filter=authors.${authorIdBase64}&sort=media.metadata.title&collapseseries=1", null, null) {
      val items = readItems<LibraryItem>(it, "results") ?: mutableListOf()
      items.forEach { item -> item.collapsedSeries?.libraryId = libraryId }
      cb(items)
    }
  }

  fun getLibraryCollections(libraryId:String, cb: (List<LibraryCollection>) -> Unit) {
    Log.d(tag, "Getting collections")
    getRequest("/api/libraries/$libraryId/collections?minified=1&sort=name&limit=1000", null, null) {
      cb(readItems<LibraryCollection>(it, "results") ?: mutableListOf())
    }
  }

  fun getSearchResults(libraryId:String, queryString:String, cb: (LibraryItemSearchResultType?) -> Unit) {
    Log.d(tag, "Doing search for library $libraryId")
    getRequest("/api/libraries/$libraryId/search?q=${URLEncoder.encode(queryString, "UTF-8")}", null, null) {
      if (it.has("error")) {
        Log.e(tag, it.getString("error") ?: "getSearchResults Failed")
        cb(null)
      } else {
        cb(readOrNull<LibraryItemSearchResultType>(it))
      }
    }
  }

  fun getAllItemsInProgress(cb: (List<ItemInProgress>) -> Unit) {
    getRequest("/api/me/items-in-progress", null, null) {
      cb(readEach(it, "libraryItems") { item -> ItemInProgress.makeFromServerObject(item as JSONObject, jacksonMapper) } ?: mutableListOf())
    }
  }

  fun playLibraryItem(libraryItemId:String, episodeId:String?, playItemRequestPayload:PlayItemRequestPayload, cb: (PlaybackSession?) -> Unit) {
    val payload = JSObject(jacksonMapper.writeValueAsString(playItemRequestPayload))

    val endpoint = if (episodeId.isNullOrEmpty()) "/api/items/$libraryItemId/play" else "/api/items/$libraryItemId/play/$episodeId"
    postRequest(endpoint, payload, null) {
      if (it.has("error")) {
        Log.e(tag, it.getString("error") ?: "Play Library Item Failed")
        cb(null)
      } else {
        it.put("serverConnectionConfigId", DeviceManager.serverConnectionConfig?.id)
        it.put("serverAddress", DeviceManager.serverAddress)
        cb(readOrNull<PlaybackSession>(it))
      }
    }
  }

  /** [cb] gets: success, the error, and whether the server surely did not count the seconds */
  fun sendProgressSync(sessionId:String, syncData: MediaProgressSyncData, cb: (Boolean, String?, Boolean) -> Unit) {
    val payload = JSObject(jacksonMapper.writeValueAsString(syncData))

    postRequest("/api/session/$sessionId/sync", payload, null, once = true) {
      if (!it.getString("error").isNullOrEmpty()) {
        cb(false, it.getString("error"), it.has("notReceived"))
      } else {
        cb(true, null, false)
      }
    }
  }

  fun sendLocalProgressSync(playbackSession:PlaybackSession, cb: (Boolean, String?) -> Unit) {
    val payload = JSObject(jacksonMapper.writeValueAsString(playbackSession))

    postRequest("/api/session/local", payload, null) {
      if (!it.getString("error").isNullOrEmpty()) {
        cb(false, it.getString("error"))
      } else {
        cb(true, null)
      }
    }
  }

  /**
   * [cb] gets: whether the server took the change, and whether it neither took nor refused it, because no whole answer
   * came or the login could not be renewed
   */
  fun updateMediaProgress(libraryItemId:String,episodeId:String?,updatePayload:JSObject, config:ServerConnectionConfig? = null, cb: (Boolean, Boolean) -> Unit) {
    Log.d(tag, "updateMediaProgress $libraryItemId $episodeId $updatePayload")
    val endpoint = if(episodeId.isNullOrEmpty()) "/api/me/progress/$libraryItemId" else "/api/me/progress/$libraryItemId/$episodeId"
    patchRequest(endpoint,updatePayload,config) {
      val error = it.getString("error")
      if (error.isNullOrEmpty()) {
        Log.d(tag, "updateMediaProgress patched progress")
      } else {
        AbsLogger.error(tag, "updateMediaProgress: The server did not take the change of $libraryItemId $episodeId ($error)")
      }
      cb(error.isNullOrEmpty(), !error.isNullOrEmpty() && !it.has("status"))
    }
  }

  private val marksOnTheWay = Collections.synchronizedSet(mutableSetOf<String>())

  /**
   * Sends the finished mark of a downloaded item, which waits on the device until the server has taken it. [cb] gets:
   * whether the server took it, false if the same mark is on its way already, and the second value of [updateMediaProgress]
   */
  fun sendFinishedMark(mark:LocalMediaProgress, updatePayload:JSObject, config:ServerConnectionConfig, cb: (Boolean, Boolean) -> Unit) {
    val key = "${mark.id} ${mark.lastUpdate}"
    if (!marksOnTheWay.add(key)) return cb(false, false)
    updateMediaProgress(mark.libraryItemId ?: "", mark.episodeId, updatePayload, config) { serverTookIt, noAnswer ->
      try {
        if (serverTookIt) DeviceManager.dbManager.endWaitingOfMark(mark)
      } finally {
        marksOnTheWay.remove(key)
        cb(serverTookIt, noAnswer)
      }
    }
  }

  /**
   * Sends the waiting marks one after the other, each with the time when it was set. A refused one stays waiting. One
   * without an answer ends the sending, because the start of the app would wait as long for each of the others
   */
  private fun sendWaitingMarks(marks:List<LocalMediaProgress>, serverProgress:List<MediaProgress>, config:ServerConnectionConfig, cb: () -> Unit) {
    val mark = marks.firstOrNull() ?: return cb()
    val sendOthers = { sendWaitingMarks(marks.drop(1), serverProgress, config, cb) }

    val isWaiting = try {
      // With the same time and the same isFinished the server has the mark already, and only its answer got lost. The same
      // time alone can come from the place in an ebook, which is sent with it
      if (serverProgress.any { mark.isMatch(it) && it.lastUpdate == mark.lastUpdate && it.isFinished == mark.isFinished }) DeviceManager.dbManager.endWaitingOfMark(mark)
      // Asked now, because the user may have changed it while the others were sent
      DeviceManager.dbManager.isMarkWaiting(mark)
    } catch (e: Exception) {
      Log.e(tag, "sendWaitingMarks: ${mark.id} cannot be read", e)
      false
    }
    if (!isWaiting) return sendOthers()
    // Another user can have signed in with this entry while the others were sent
    if (config.userId != mark.serverUserId) return cb()

    val updatePayload = JSObject()
    updatePayload.put("isFinished", mark.isFinished)
    updatePayload.put("lastUpdate", mark.lastUpdate)
    if (mark.isFinished) mark.finishedAt?.let { updatePayload.put("finishedAt", it) } // else the server takes its own time
    sendFinishedMark(mark, updatePayload, config) { _, noAnswer -> if (noAnswer) cb() else sendOthers() }
  }

  fun getMediaProgress(libraryItemId:String, episodeId:String?, serverConnectionConfig:ServerConnectionConfig?, cb: (MediaProgress?) -> Unit) {
    val endpoint = if(episodeId.isNullOrEmpty()) "/api/me/progress/$libraryItemId" else "/api/me/progress/$libraryItemId/$episodeId"

    // TODO: Using ping client here allows for shorter timeout (3 seconds), maybe rename or make diff client for requests requiring quicker response
    getRequest(endpoint, pingClient, serverConnectionConfig) {
      if (it.has("error")) {
        Log.e(tag, "getMediaProgress: Failed to get progress")
        cb(null)
      } else {
        cb(readOrNull<MediaProgress>(it))
      }
    }
  }

  fun getPlaybackSession(playbackSessionId:String, cb: (PlaybackSession?) -> Unit) {
    Log.d(tag, "getPlaybackSession for $playbackSessionId for server ${DeviceManager.serverAddress}")
    val endpoint = "/api/session/$playbackSessionId"
    getRequest(endpoint, null, null) {
      val err = it.getString("error")
      if (!err.isNullOrEmpty()) {
        cb(null)
      } else {
        cb(readOrNull<PlaybackSession>(it))
      }
    }
  }

  fun pingServer(config:ServerConnectionConfig, cb: (Boolean) -> Unit) {
    Log.d(tag, "pingServer: Pinging ${config.address}")
    getRequest("/ping", pingClient, config) {
      val success = it.getString("success")
      if (success.isNullOrEmpty()) {
        Log.d(tag, "pingServer: Ping ${config.address} Failed")
        cb(false)
      } else {
        Log.d(tag, "pingServer: Ping ${config.address} Successful")
        cb(true)
      }
    }
  }

  fun closePlaybackSession(playbackSessionId:String, config:ServerConnectionConfig?, cb: (Boolean) -> Unit) {
    Log.d(tag, "closePlaybackSession: playbackSessionId=$playbackSessionId")
    postRequest("/api/session/$playbackSessionId/close", null, config) {
      cb(true)
    }
  }

  fun authorize(config:ServerConnectionConfig, cb: (MutableList<MediaProgress>?) -> Unit) {
    Log.d(tag, "authorize: Authorizing ${config.address}")
    postRequest("/api/authorize", JSObject(), config) {
      val error = it.getString("error")
      if (!error.isNullOrEmpty()) {
        Log.d(tag, "authorize: Authorize ${config.address} Failed: $error")
        cb(null)
      } else {
        Log.d(tag, "authorize: Authorize ${config.address} Successful")
        val user = it.getJSObject("user")
        cb(if (user == null) mutableListOf() else readItems<MediaProgress>(user, "mediaProgress"))
      }
    }
  }

  fun sendSyncLocalSessions(playbackSessions:List<PlaybackSession>, cb: (Boolean, String?) -> Unit) {
    @SuppressLint("HardwareIds")
    val deviceId = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ANDROID_ID)
    val deviceInfo = DeviceInfo(deviceId, Build.MANUFACTURER, Build.MODEL, Build.VERSION.SDK_INT, BuildConfig.VERSION_NAME)

    val payload = JSObject(jacksonMapper.writeValueAsString(LocalSessionsSyncRequestPayload(playbackSessions, deviceInfo)))
    AbsLogger.info("ApiHandler", "sendSyncLocalSessions: Sending ${playbackSessions.size} saved local playback sessions to server (${DeviceManager.serverConnectionConfigName})")

    postRequest("/api/session/local-all", payload, null) {
      if (!it.getString("error").isNullOrEmpty()) {
        AbsLogger.error("ApiHandler", "sendSyncLocalSessions: Failed to sync local sessions. (${it.getString("error")})")
        cb(false, it.getString("error"))
      } else {
        val response = readOrNull<LocalSessionsSyncResponsePayload>(it) ?: return@postRequest cb(false, "Invalid response body")
        response.results.forEach { localSessionSyncResult ->
          Log.d(tag, "Synced session result ${localSessionSyncResult.id}|${localSessionSyncResult.progressSynced}|${localSessionSyncResult.success}")

          playbackSessions.find { ps -> ps.id == localSessionSyncResult.id }?.let { session ->
            if (localSessionSyncResult.progressSynced == true) {
              val syncResult = SyncResult(true, true, "Progress synced on server")
              MediaEventManager.saveEvent(session, syncResult)

              AbsLogger.info("ApiHandler", "sendSyncLocalSessions: Synced session \"${session.displayTitle}\" with server, server progress was updated for item ${session.mediaItemId}")
            } else if (!localSessionSyncResult.success) {
              AbsLogger.error("ApiHandler", "sendSyncLocalSessions: Failed to sync session \"${session.displayTitle}\" with server. Error: ${localSessionSyncResult.error}")
            } else {
              AbsLogger.info("ApiHandler", "sendSyncLocalSessions: Synced session \"${session.displayTitle}\" with server. Server progress was up-to-date for item ${session.mediaItemId}")
            }
          }
        }
        cb(true, null)
      }
    }
  }

  fun syncLocalMediaProgressForUser(cb: () -> Unit) {
    AbsLogger.info("ApiHandler", "[ApiHandler] syncLocalMediaProgressForUser: Server connection ${DeviceManager.serverConnectionConfigName}")

    // Get all local media progress for this server
    val config = DeviceManager.serverConnectionConfig
    val allLocalMediaProgress = DeviceManager.dbManager.getAllLocalMediaProgress().filter { it.serverConnectionConfigId == config?.id }
    if (config == null || allLocalMediaProgress.isEmpty()) {
      AbsLogger.info("ApiHandler", "[ApiHandler] syncLocalMediaProgressForUser: No local media progress to sync")
      return cb()
    }

    AbsLogger.info("ApiHandler", "syncLocalMediaProgressForUser: Found ${allLocalMediaProgress.size} local media progress")

    getCurrentUser { user ->
      if (user == null) {
        AbsLogger.error("ApiHandler", "syncLocalMediaProgressForUser: Failed to load user from server (${DeviceManager.serverConnectionConfigName})")
        cb()
      } else {
        var numLocalMediaProgressUptToDate = 0
        var numLocalMediaProgressUpdated = 0

        // Compare server user progress with local progress
        user.mediaProgress.forEach { mediaProgress ->
          // Get matching local media progress
          allLocalMediaProgress.find { it.isMatch(mediaProgress) }?.let { localMediaProgress ->
            if (mediaProgress.lastUpdate > localMediaProgress.lastUpdate) {
              val updateLogs = mutableListOf<String>()
              if (mediaProgress.progress != localMediaProgress.progress) {
                updateLogs.add("Updated progress from ${localMediaProgress.progress} to ${mediaProgress.progress}")
              }
              if (mediaProgress.currentTime != localMediaProgress.currentTime) {
                updateLogs.add("Updated currentTime from ${localMediaProgress.currentTime} to ${mediaProgress.currentTime}")
              }
              if (mediaProgress.isFinished != localMediaProgress.isFinished) {
                updateLogs.add("Updated isFinished from ${localMediaProgress.isFinished} to ${mediaProgress.isFinished}")
              }
              if (mediaProgress.ebookProgress != localMediaProgress.ebookProgress) {
                updateLogs.add("Updated ebookProgress from ${localMediaProgress.isFinished} to ${mediaProgress.isFinished}")
              }
              if (updateLogs.isNotEmpty()) {
                AbsLogger.info("ApiHandler", "syncLocalMediaProgressForUser: Server progress for item \"${mediaProgress.mediaItemId}\" is more recent than local (server lastUpdate=${mediaProgress.lastUpdate}, local lastUpdate=${localMediaProgress.lastUpdate}). ${updateLogs.joinToString()}")
              }

              localMediaProgress.updateFromServerMediaProgress(mediaProgress)

              // Only report sync if progress changed
              if (updateLogs.isNotEmpty()) {
                MediaEventManager.syncEvent(mediaProgress, "Sync on server connection")
              }
              DeviceManager.dbManager.saveLocalMediaProgress(localMediaProgress)
              numLocalMediaProgressUpdated++
            } else if (localMediaProgress.lastUpdate > mediaProgress.lastUpdate && localMediaProgress.ebookLocation != null && localMediaProgress.ebookLocation != mediaProgress.ebookLocation) {
              // Patch ebook progress to server
              AbsLogger.info("ApiHandler", "syncLocalMediaProgressForUser: Local progress for ebook item \"${mediaProgress.mediaItemId}\" is more recent than server progress. Local progress last updated ${localMediaProgress.lastUpdate}, server progress last updated ${mediaProgress.lastUpdate}. Sending server request to update ebook progress from ${mediaProgress.ebookProgress} to ${localMediaProgress.ebookProgress}")
              val endpoint = "/api/me/progress/${localMediaProgress.libraryItemId}"
              val updatePayload = JSObject()
              updatePayload.put("ebookLocation", localMediaProgress.ebookLocation)
              updatePayload.put("ebookProgress", localMediaProgress.ebookProgress)
              updatePayload.put("lastUpdate", localMediaProgress.lastUpdate)
              patchRequest(endpoint,updatePayload) {
                AbsLogger.info("ApiHandler", "syncLocalMediaProgressForUser: Successfully updated server ebook progress for item item \"${mediaProgress.mediaItemId}\"")
              }
            } else {
              numLocalMediaProgressUptToDate++
            }
          }
        }

        AbsLogger.info("ApiHandler", "syncLocalMediaProgressForUser: Finishing syncing local media progress with server. $numLocalMediaProgressUptToDate up-to-date, $numLocalMediaProgressUpdated updated")

        // Where the server was newer, the mark has ended above. A mark belongs to an account and not only to a server
        val waitingMarks = allLocalMediaProgress.filter { it.finishedNotSent && it.serverUserId == user.id }
        sendWaitingMarks(waitingMarks, user.mediaProgress, config, cb)
      }
    }
  }
}

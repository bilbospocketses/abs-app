// The Android half of Capacitor, faked at the message boundary. The page runs the app's real JavaScript and Capacitor's
// real native-bridge.js; only what the Java and Kotlin code would answer is made up here. A call nobody wrote an
// answer for is recorded and fails the test.
//
// The answers are those of a fresh install on a Google TV, signed in to one server, with nothing downloaded. Each was
// read in the plugin's own source: android/app/src/main/java/com/audiobookshelf/app/plugins/*.kt, and the Android part
// of the Capacitor plugins in node_modules. Two rules hold for all of them (Capacitor's PluginCall and MessageHandler):
//   call.resolve() without an object reaches the page as undefined, not as {}. Here: no return value.
//   call.reject(message) reaches the page as a rejected promise. Here: throw new Rejection(message). Any other error is a
//   mistake in the fakes themselves, and fails the test.
import { SERVER, TOKEN, USER_ID, USERNAME, VERSION } from './fake-server.mjs'
import { Activity } from './activity.mjs'

const promises = (...names) => names.map((name) => ({ name, rtype: 'promise' }))
// Every plugin inherits these from Capacitor's Plugin class
const inherited = [{ name: 'addListener', rtype: 'none' }, { name: 'removeListener', rtype: 'none' }, ...promises('removeAllListeners', 'checkPermissions', 'requestPermissions')]
const plugin = (name, ...methods) => ({ name, methods: [...inherited, ...methods] })

// What the native side tells the page it can do. A plugin or method missing here is "not implemented on android" to the
// app, as it would be on a device.
export const HEADERS = [
  plugin('CapacitorCookies', ...promises('getCookies', 'setCookie', 'deleteCookie', 'clearCookies', 'clearAllCookies')),
  plugin('CapacitorHttp', ...promises('request', 'get', 'post', 'put', 'patch', 'delete')),
  plugin('WebView', ...promises('setServerAssetPath', 'setServerBasePath', 'getServerBasePath', 'persistServerBasePath')),
  plugin('App', ...promises('exitApp', 'getInfo', 'getLaunchUrl', 'getState', 'minimizeApp')),
  plugin('Browser', ...promises('open', 'close')),
  plugin('Clipboard', ...promises('write', 'read')),
  plugin('Dialog', ...promises('alert', 'confirm', 'prompt')),
  plugin('FileSharer', ...promises('share')),
  plugin('Haptics', ...promises('vibrate', 'impact', 'notification', 'selectionStart', 'selectionChanged', 'selectionEnd')),
  plugin('KeepAwake', ...promises('keepAwake', 'allowSleep', 'isSupported', 'isKeptAwake')),
  plugin('Network', ...promises('getStatus')),
  plugin('Preferences', ...promises('configure', 'get', 'set', 'remove', 'keys', 'clear', 'migrate', 'removeOld')),
  plugin('StatusBar', ...promises('setStyle', 'setBackgroundColor', 'hide', 'show', 'getInfo', 'setOverlaysWebView')),
  plugin('VolumeButtons', ...promises('isWatching', 'clearWatch'), { name: 'watchVolume', rtype: 'callback' }),
  plugin('AbsDialog', ...promises('confirm')),
  plugin('AbsLogger', ...promises('info', 'error', 'getAllLogs', 'clearLogs')),
  plugin('AbsFileSystem', ...promises('selectFolder', 'requestStoragePermission', 'checkStoragePermission', 'checkFolderPermissions', 'getSDKVersion', 'removeFolder', 'removeLocalLibraryItem', 'deleteItem', 'deleteTrackFromItem')),
  plugin('AbsDownloader', ...promises('downloadLibraryItem')),
  plugin(
    'AbsDatabase',
    ...promises('getDeviceData', 'getLocalFolders', 'getLocalFolder', 'getLocalLibraryItem', 'getLocalLibraryItemByLId', 'getLocalLibraryItems', 'getLocalLibraryItemsInFolder', 'setCurrentServerConnectionConfig', 'updateServerConnectionTokens', 'removeServerConnectionConfig'),
    ...promises('getRefreshToken', 'clearRefreshToken', 'getAccessToken', 'logout', 'getAllLocalMediaProgress', 'getLocalMediaProgressForServerItem', 'removeLocalMediaProgress', 'syncLocalSessionsWithServer', 'syncServerMediaProgressWithLocalMediaProgress'),
    ...promises('updateLocalMediaProgressFinished', 'updateLocalEbookProgress', 'updateLocalTrackOrder', 'updateDeviceSettings', 'getMediaItemHistory')
  ),
  plugin('AbsAudioPlayer', ...promises('prepareLibraryItem', 'getCurrentTime', 'pausePlayer', 'playPlayer', 'playPause', 'seek', 'seekForward', 'seekBackward', 'setPlaybackSpeed', 'closePlayback', 'setSleepTimer', 'getSleepTimerTime', 'increaseSleepTime', 'decreaseSleepTime', 'cancelSleepTimer', 'requestSession', 'getIsCastAvailable'))
]

// DeviceSettings.default() in data/DeviceClasses.kt
const DEFAULT_SETTINGS = {
  disableAutoRewind: false,
  enableAltView: true, // the plain layout; false is the wooden bookshelf
  allowSeekingOnMediaControls: false,
  jumpBackwardsTime: 10,
  jumpForwardTime: 10,
  enableMp3IndexSeeking: false,
  disableShakeToResetSleepTimer: false,
  shakeSensitivity: 'MEDIUM',
  lockOrientation: 'NONE',
  hapticFeedback: 'LIGHT',
  autoSleepTimer: false,
  autoSleepTimerStartTime: '22:00',
  autoSleepTimerEndTime: '06:00',
  autoSleepTimerAutoRewind: false,
  autoSleepTimerAutoRewindTime: 300000,
  sleepTimerLength: 900000,
  disableSleepTimerFadeOut: false,
  disableSleepTimerResetFeedback: false,
  enableSleepTimerAlmostDoneChime: false,
  languageCode: 'en-us',
  downloadUsingCellular: 'ALWAYS',
  streamingUsingCellular: 'ALWAYS',
  androidAutoBrowseLimitForGrouping: 100,
  androidAutoBrowseSeriesSequenceOrder: 'ASC'
}

class Rejection extends Error {}

export class FakeNative {
  constructor({ server, isAndroidTv, deviceSettings = {} }) {
    this.server = server
    this.isAndroidTv = isAndroidTv
    this.activity = new Activity()
    this.calls = []
    this.unhandled = []
    this.listeners = new Map()
    this.volumeWatch = null
    this.preferences = new Map()
    const connection = { id: 'connection-1', index: 0, name: `${SERVER} (${USERNAME})`, address: SERVER, version: VERSION, userId: USER_ID, username: USERNAME, token: TOKEN, customHeaders: null }
    this.deviceData = { serverConnectionConfigs: [connection], lastServerConnectionConfigId: connection.id, deviceSettings: { ...DEFAULT_SETTINGS, ...deviceSettings }, lastPlaybackSession: null }
  }

  async attach(page) {
    this.page = page
    await page.exposeBinding('__nativePost', (_source, json) => this.onMessage(JSON.parse(json)))
  }

  called(plugin, method) {
    return this.calls.filter((c) => c.pluginId === plugin && c.methodName === method)
  }

  // An event from Android, such as the remote's Back button
  async emit(plugin, event, data = {}) {
    const ids = this.listeners.get(`${plugin}.${event}`) || []
    if (!ids.length) throw new Error(`the app is not listening for ${plugin}.${event}`)
    for (const callbackId of ids) await this.send({ save: true, callbackId, pluginId: plugin, methodName: 'addListener', success: true, data })
  }

  async volumeKey(direction) {
    if (!this.volumeWatch) throw new Error('the app is not watching the volume keys')
    await this.send({ save: true, callbackId: this.volumeWatch, pluginId: 'VolumeButtons', methodName: 'watchVolume', success: true, data: { direction } })
  }

  send(result) {
    return this.page.evaluate((r) => window.Capacitor.fromNative(r), result)
  }

  async onMessage(call) {
    const { callbackId, pluginId, methodName, options } = call
    const event = `${pluginId}.${options?.eventName}`
    if (methodName === 'addListener') return void this.listeners.set(event, [...(this.listeners.get(event) || []), callbackId])
    if (methodName === 'removeListener')
      return void this.listeners.set(
        event,
        (this.listeners.get(event) || []).filter((id) => id !== options.callbackId)
      )
    this.calls.push(call)

    const done = this.activity.begin()
    try {
      const result = { save: false, callbackId, pluginId, methodName }
      try {
        const data = await this.answer(pluginId, methodName, options, callbackId)
        if (data === KEEP) return
        Object.assign(result, { success: true }, data !== undefined && { data })
      } catch (error) {
        if (!(error instanceof Rejection)) this.unhandled.push(`${pluginId}.${methodName}: ${error.stack}`)
        Object.assign(result, { success: false, error: { message: error.message } })
      }
      if (callbackId !== '-1') await this.send(result)
    } catch (error) {
      if (!this.page.isClosed()) this.unhandled.push(`${pluginId}.${methodName}: ${error.message}`)
    } finally {
      done()
    }
  }

  async answer(plugin, method, options, callbackId) {
    switch (`${plugin}.${method}`) {
      case 'CapacitorHttp.request': {
        const { data, ...reply } = await this.server.handle(options)
        // HttpRequestHandler.java: a body that is not JSON arrives as text, unless the app asked for bytes
        const bytes = ['arraybuffer', 'blob'].includes(options.responseType)
        return { ...reply, ...(reply.status >= 400 && { error: true }), data: Buffer.isBuffer(data) ? data.toString(bytes ? 'base64' : 'utf8') : data }
      }
      case 'Network.getStatus':
        return { connected: true, connectionType: 'wifi' }
      case 'Preferences.get':
        return { value: this.preferences.get(options.key) ?? null }
      case 'Preferences.set':
        return void this.preferences.set(options.key, options.value)
      case 'Preferences.remove':
        return void this.preferences.delete(options.key)

      case 'VolumeButtons.isWatching':
        return { value: !!this.volumeWatch }
      case 'VolumeButtons.watchVolume':
        if (this.volumeWatch) throw new Rejection('Volume buttons has already been watched')
        this.volumeWatch = callbackId
        return KEEP
      case 'VolumeButtons.clearWatch':
        if (!this.volumeWatch) throw new Rejection('Volume buttons has not been been watched')
        this.volumeWatch = null
        return

      case 'AbsDatabase.getDeviceData':
        return { ...this.deviceData, isAndroidTv: this.isAndroidTv }
      case 'AbsDatabase.updateDeviceSettings': // answers without isAndroidTv, as Kotlin does
        this.deviceData.deviceSettings = { ...options }
        return this.deviceData
      case 'AbsDatabase.setCurrentServerConnectionConfig': {
        const saved = this.deviceData.serverConnectionConfigs.find((c) => c.id === options.id)
        if (!saved) break // a new server: no test signs in yet
        const { userId, username, version, token } = options
        Object.assign(saved, { userId, username, version, token, name: `${saved.address} (${username})` })
        this.deviceData.lastServerConnectionConfigId = saved.id
        return saved
      }
      case 'AbsDatabase.updateServerConnectionTokens': {
        // Saves a renewed login for its own server
        const saved = this.deviceData.serverConnectionConfigs.find((c) => c.id === options.serverConnectionConfigId)
        if (saved && options.accessToken) saved.token = options.accessToken
        return
      }
      case 'AbsDatabase.getLocalLibraryItems':
      case 'AbsDatabase.getAllLocalMediaProgress':
      case 'AbsDatabase.getLocalFolders':
        return { value: [] }

      case 'AbsAudioPlayer.getIsCastAvailable':
        return { value: false }
      case 'AbsFileSystem.checkStoragePermission':
        return { value: true }
      case 'AbsFileSystem.getSDKVersion':
        return { version: 34 }

      // Nothing is downloaded, so there is no such item
      case 'AbsDatabase.getLocalLibraryItem':
      case 'AbsDatabase.getLocalLibraryItemByLId':
      case 'AbsDatabase.getLocalMediaProgressForServerItem':
      // Done, with nothing to tell
      case 'AbsDatabase.syncLocalSessionsWithServer':
      case 'Console.log':
      case 'StatusBar.setStyle':
      case 'StatusBar.show':
      case 'StatusBar.hide':
      case 'Haptics.impact':
      case 'KeepAwake.keepAwake':
      case 'KeepAwake.allowSleep':
      case 'AbsLogger.info':
      case 'AbsLogger.error':
        return
    }
    throw new Error(`no answer written for ${plugin}.${method}`)
  }
}

// The call stays open: Android answers it later, with every volume key
const KEEP = Symbol('keep')

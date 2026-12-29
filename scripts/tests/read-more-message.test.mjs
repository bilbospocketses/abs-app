// The three messages with "Close" and "Read more". Runs the pages' own code.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
const strings = JSON.parse(read('strings/en-us.json'))
const { ButtonClose, ButtonReadMore } = strings
const MIXIN = 'mixins/readMoreMessage'

const messages = [
  {
    name: 'old server sign-in',
    file: 'components/connection/ServerConnectForm.vue',
    method: 'showOldAuthWarningDialog',
    title: 'Old Server Auth Warning',
    message: strings.MessageOldServerAuthWarningHelp,
    url: 'https://github.com/advplyr/audiobookshelf/discussions/4460'
  },
  {
    name: 'local folders',
    file: 'pages/localMedia/folders/index.vue',
    method: 'showLocalFolderMoreInfo',
    title: strings.HeaderLocalFolders,
    message: strings.MessageLocalFolderDescription,
    url: 'https://www.audiobookshelf.org/guides/android_app_shared_storage'
  },
  {
    name: 'MP3 jumping',
    file: 'pages/settings.vue',
    method: 'showConfirmMp3IndexSeeking',
    title: strings.LabelEnableMp3IndexSeeking,
    message: strings.LabelEnableMp3IndexSeekingHelp,
    url: 'https://exoplayer.dev/troubleshooting.html#why-is-seeking-inaccurate-in-some-mp3-files'
  }
]

/** Runs a file of the app. The mixin is the real one, every other import a stand-in. */
function load(path, standIns) {
  const file = read(path)
  const script = file.includes('<script>') ? file.slice(file.indexOf('<script>') + '<script>'.length, file.lastIndexOf('</script>')) : file
  const imports = { window: standIns.window }
  const body = script.replace(/^import (.+) from '(.+)'$/gm, (_, names, from) => {
    if (names.startsWith('{')) for (const name of names.match(/\w+/g)) imports[name] = standIns[name]
    else imports[names] = from === `@/${MIXIN}` ? load(`${MIXIN}.js`, standIns) : {}
    return ''
  })
  return new Function(...Object.keys(imports), body.replace('export default', 'return'))(...Object.values(imports))
}

/** Which answer a press on the button with this name gives. */
function answerOf(button, okButton, cancelButton) {
  assert.ok([okButton, cancelButton].includes(button), `no button "${button}", only "${okButton}" and "${cancelButton}"`)
  return button === okButton
}

/** Opens a message on a platform and does one thing with it: a button's name, 'Back', 'beside' or 'Escape'. */
async function show({ file, method }, platform, action) {
  const seen = { opened: [], dialogs: [] }
  // Android's message, as Dialog.java of @capacitor/dialog builds it
  const androidAnswer = ({ okButtonTitle = 'OK', cancelButtonTitle = 'Cancel' }) => {
    if (action === 'Back' || action === 'beside') return { value: false, canceled: true }
    if (action === 'no "canceled"') return { value: false }
    return { value: answerOf(action, okButtonTitle, cancelButtonTitle), canceled: false }
  }
  const pluginAnswer = {
    android: (options) => ({ value: androidAnswer(options).value }),
    ios: ({ okButtonTitle = 'OK', cancelButtonTitle = 'Cancel' }) => ({ value: answerOf(action, okButtonTitle, cancelButtonTitle) }),
    // window.confirm has its own button names
    web: () => ({ value: action === 'Escape' ? false : answerOf(action, 'OK', 'Cancel') })
  }
  const component = load(file, {
    window: { open: (...args) => seen.opened.push(args) },
    Dialog: { confirm: async (options) => (seen.dialogs.push(options), pluginAnswer[platform](options)) },
    AbsDialog: {
      confirm: async (options) => {
        assert.equal(platform, 'android', 'AbsDialog is there on Android only')
        seen.dialogs.push(options)
        return androidAnswer(options)
      }
    }
  })
  const view = { $strings: strings, $platform: platform }
  Object.assign(view, component.data.call(view), ...(component.mixins || []).map((mixin) => mixin.methods), component.methods)
  await view[method]()
  assert.equal(seen.dialogs.length, 1)
  return seen
}

for (const message of messages) {
  const opensNothing = (platform, action) =>
    test(`${message.name}, ${platform}: ${action} opens nothing`, async () => {
      assert.deepEqual((await show(message, platform, action)).opened, [])
    })
  const opensThePage = (platform, action) =>
    test(`${message.name}, ${platform}: ${action} opens the web page once`, async () => {
      assert.deepEqual((await show(message, platform, action)).opened, [[message.url, '_blank']])
    })

  // On a TV with Android 11 or newer the OK button has the focus when the message opens, so that one has to be "Close"
  test(`${message.name}: "Close" is the OK button, "Read more" the Cancel button`, async () => {
    const { dialogs } = await show(message, 'android', 'Back')
    assert.deepEqual(dialogs, [{ title: message.title, message: message.message, okButtonTitle: ButtonClose, cancelButtonTitle: ButtonReadMore }])
  })

  opensNothing('android', 'Back')
  opensNothing('android', 'beside')
  opensNothing('android', ButtonClose)
  opensNothing('android', 'no "canceled"')
  opensThePage('android', ButtonReadMore)

  opensNothing('ios', ButtonClose)
  opensThePage('ios', ButtonReadMore)

  opensNothing('web', 'Cancel')
  opensNothing('web', 'Escape')
  opensThePage('web', 'OK')
}

test('the Android app has the plugin that the messages call', () => {
  const kotlin = 'android/app/src/main/java/com/audiobookshelf/app'
  assert.match(read('plugins/capacitor/AbsDialog.js'), /registerPlugin\('AbsDialog'\)/)
  assert.match(read(`${kotlin}/plugins/AbsDialog.kt`), /@CapacitorPlugin\(name = "AbsDialog"\)\s+class AbsDialog : Plugin\(\)/)
  assert.match(read(`${kotlin}/MainActivity.kt`), /^    registerPlugin\(AbsDialog::class\.java\)$/m)
})

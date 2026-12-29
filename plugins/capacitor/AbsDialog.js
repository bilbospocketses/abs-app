import { registerPlugin } from '@capacitor/core'

// Android only, see AbsDialog.kt. Elsewhere use Dialog of @capacitor/dialog
const AbsDialog = registerPlugin('AbsDialog')

export { AbsDialog }

import { Dialog } from '@capacitor/dialog'
import { AbsDialog } from '@/plugins/capacitor'

export default {
  methods: {
    /** Shows a message with the buttons "Close" and "Read more". Only "Read more" opens the web page. */
    async showReadMoreMessage({ title, message, url }) {
      const options = {
        title,
        message,
        // On a TV with Android 11 or newer this button has the focus when the message opens
        okButtonTitle: this.$strings.ButtonClose,
        cancelButtonTitle: this.$strings.ButtonReadMore
      }

      let readMore
      if (this.$platform === 'android') {
        // Back and a tap beside the message give the value of "Read more" too, but with canceled: true
        const { value, canceled } = await AbsDialog.confirm(options)
        readMore = value === false && canceled === false
      } else {
        const { value } = await Dialog.confirm(options)
        // The browser shows its own OK and Cancel, and Escape answers like Cancel, so there only OK opens the page
        readMore = this.$platform === 'ios' ? value === false : value === true
      }
      if (readMore) window.open(url, '_blank')
    }
  }
}

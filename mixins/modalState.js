// Modals that are open right now. The store flag and the class on <html> say "a modal
// is open", so a modal that closes must leave both alone while another one is open.
const openModals = new Set()

// Used by Modal.vue and FullscreenModal.vue. An open modal is moved from its place in
// the page to <body> (`this.el`), so it has to clean up after itself.
//
// `modal-swapped` on the event bus: a modal opened or closed while another one stays
// open. isModalOpen does not change then, so the TV code would not notice.
export default {
  methods: {
    setModalOpen() {
      clearTimeout(this.hideTimer)
      this.el.removeAttribute('data-modal-closing')
      const isOverAnother = openModals.size > 0
      openModals.add(this)
      this.$store.commit('globals/setIsModalOpen', true)
      document.documentElement.classList.add('modal-open')
      document.body.appendChild(this.el)
      if (isOverAnother) this.$eventBus.$emit('modal-swapped')
    },
    // slideOutMs: how long the element stays on screen for its closing animation
    setModalClosed(slideOutMs = 0) {
      openModals.delete(this)
      if (slideOutMs) {
        // Still on screen, but findTopModal() (plugins/tv/selectors.js) skips it from now on
        this.el.setAttribute('data-modal-closing', '')
        // On TV it must not keep the focus either: OK would press its button once more
        if (this.$store.state.isAndroidTv && this.el.contains(document.activeElement)) document.activeElement.blur()
        this.hideTimer = setTimeout(this.removeModal, slideOutMs)
      } else {
        this.removeModal()
      }
      if (openModals.size) this.$eventBus.$emit('modal-swapped')
      else this.$store.commit('globals/setIsModalOpen', false)
    },
    removeModal() {
      this.el.remove()
      if (!openModals.size) document.documentElement.classList.remove('modal-open')
    }
  },
  beforeDestroy() {
    // Not on the page: it never opened, or closed long ago
    if (!this.el?.parentNode) return
    clearTimeout(this.hideTimer)
    // The modal underneath only needs a new focus if this one had it
    const hadFocus = this.el.contains(document.activeElement)
    openModals.delete(this)
    this.removeModal()
    if (!openModals.size) this.$store.commit('globals/setIsModalOpen', false)
    else if (hadFocus) this.$eventBus.$emit('modal-swapped')
  }
}

// Modals that are open right now. The store flag and the class on <html> say "a modal
// is open", so a modal that closes must leave both alone while another one is open.
const openModals = new Set()

// Used by Modal.vue and FullscreenModal.vue. An open modal is moved from its place in
// the page to <body> (`this.el`), so it has to clean up after itself.
//
// `top-modal-changed` on the event bus: another modal is on top now, because it opened or
// because the one above it is gone. isModalOpen cannot tell: it stays true when a modal
// opens over another one, and when one closes and another opens in the same tick.
export default {
  methods: {
    setModalOpen() {
      clearTimeout(this.hideTimer)
      this.el.removeAttribute('data-modal-closing')
      openModals.add(this)
      this.$store.commit('globals/setIsModalOpen', true)
      document.documentElement.classList.add('modal-open')
      document.body.appendChild(this.el)
      this.$eventBus.$emit('top-modal-changed')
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
      if (openModals.size) this.$eventBus.$emit('top-modal-changed')
      else this.$store.commit('globals/setIsModalOpen', false)
    },
    removeModal() {
      this.hideTimer = null
      this.el.remove()
      if (!openModals.size) document.documentElement.classList.remove('modal-open')
    }
  },
  beforeDestroy() {
    // It never opened, or closed long ago. Whether its element is on the page says nothing:
    // with a v-if on the modal itself, Vue has taken it off already
    if (!openModals.has(this) && !this.hideTimer) return
    clearTimeout(this.hideTimer)
    // The modal underneath only needs a new focus if this one had it, or if nothing has it
    const hadFocus = this.el.contains(document.activeElement) || document.activeElement === document.body
    openModals.delete(this)
    this.removeModal()
    if (!openModals.size) this.$store.commit('globals/setIsModalOpen', false)
    else if (hadFocus) this.$eventBus.$emit('top-modal-changed')
  }
}

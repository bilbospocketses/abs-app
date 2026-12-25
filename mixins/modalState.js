// Modals that are open right now. The store flag and the class on <html> say "a modal
// is open", so a modal that closes must leave both alone while another one is open.
const openModals = new Set()

// Used by Modal.vue and FullscreenModal.vue. An open modal is moved from its place in
// the page to <body> (`this.el`), so it has to clean up after itself.
export default {
  methods: {
    setModalOpen() {
      clearTimeout(this.hideTimer)
      openModals.add(this)
      this.$store.commit('globals/setIsModalOpen', true)
      document.documentElement.classList.add('modal-open')
      document.body.appendChild(this.el)
    },
    // slideOutMs: how long the element stays on screen for its closing animation
    setModalClosed(slideOutMs = 0) {
      openModals.delete(this)
      if (openModals.size) this.$eventBus.$emit('modal-swapped')
      else this.$store.commit('globals/setIsModalOpen', false)

      if (slideOutMs) this.hideTimer = setTimeout(this.removeModal, slideOutMs)
      else this.removeModal()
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

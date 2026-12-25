// Modals that are open right now. The store flag and the class on <html> say "a modal
// is open", so a modal that closes must leave both alone while another one is open.
const openModals = new Set()

export default {
  methods: {
    setModalOpen() {
      openModals.add(this)
      this.$store.commit('globals/setIsModalOpen', true)
      document.documentElement.classList.add('modal-open')
    },
    setModalClosed() {
      openModals.delete(this)
      if (openModals.size) {
        this.$eventBus.$emit('modal-swapped')
        return
      }
      this.$store.commit('globals/setIsModalOpen', false)
    },
    removeModalOpenClass() {
      if (!openModals.size) document.documentElement.classList.remove('modal-open')
    }
  },
  beforeDestroy() {
    openModals.delete(this)
  }
}

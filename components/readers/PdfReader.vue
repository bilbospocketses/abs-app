<template>
  <div class="w-full h-full relative">
    <div v-show="canGoPrev" class="absolute top-0 left-0 h-full w-1/2 hover:opacity-100 opacity-0 z-10 cursor-pointer" @click.stop.prevent="prev" @mousedown.prevent>
      <div class="flex items-center justify-center h-full w-1/2">
        <span class="material-symbols text-5xl text-white cursor-pointer text-opacity-30 hover:text-opacity-90">arrow_back_ios</span>
      </div>
    </div>
    <div v-show="canGoNext" class="absolute top-0 right-0 h-full w-1/2 hover:opacity-100 opacity-0 z-10 cursor-pointer" @click.stop.prevent="next" @mousedown.prevent>
      <div class="flex items-center justify-center h-full w-1/2 ml-auto">
        <span class="material-symbols text-5xl text-white cursor-pointer text-opacity-30 hover:text-opacity-90">arrow_forward_ios</span>
      </div>
    </div>

    <div class="h-full flex items-center justify-center">
      <div :style="{ width: pdfWidth + 'px', height: pdfHeight + 'px' }" class="w-full h-full overflow-auto">
        <div v-if="loadedRatio > 0 && loadedRatio < 1" style="background-color: green; color: white; text-align: center" :style="{ width: loadedRatio * 100 + '%' }">{{ Math.floor(loadedRatio * 100) }}%</div>
        <pdf v-if="isLoaded" ref="pdf" class="m-auto z-10 border border-black border-opacity-20 shadow-md bg-white" :src="loading.task" :page="page" :rotate="rotate" @error="error" @num-pages="numPagesLoaded" @link-clicked="page = $event" @loaded="loadedEvt" @page-size="placeLinks"></pdf>
      </div>
    </div>

    <div class="fixed left-0 h-8 w-full bg-bg px-4 flex items-center text-fg-muted" :style="{ bottom: isPlayerOpen ? '120px' : '0px' }">
      <div class="flex-grow" />
      <p class="text-xs">{{ page }} / {{ numPages }}</p>
    </div>
  </div>
</template>

<script>
import pdf from '@teckel/vue-pdf'
import { RenderingCancelledException } from 'pdfjs-dist/es5/build/pdf' // spelling: allow, the library's own name
import { isOutsideLink, keepReachable } from '@/plugins/cleanHtml'
import { NO_PROGRESS_LIMIT } from '@/utils/endWhenStalled'

// The PDF library reads all books in one worker, and closing a book takes the worker away from the others.
// So a book is only loaded when the one before it is closed.
let lastBookClosed = Promise.resolve()

export default {
  components: {
    pdf
  },
  props: {
    url: String,
    libraryItem: {
      type: Object,
      default: () => {}
    },
    isLocal: Boolean,
    keepProgress: Boolean
  },
  data() {
    return {
      rotate: 0,
      loadedRatio: 0,
      page: 1,
      numPages: 0,
      windowWidth: 0,
      windowHeight: 0,
      isLoaded: false,
      isRefreshing: false
    }
  },
  computed: {
    userToken() {
      return this.$store.getters['user/getToken']
    },
    localLibraryItem() {
      if (this.isLocal) return this.libraryItem
      return this.libraryItem.localLibraryItem || null
    },
    localLibraryItemId() {
      return this.localLibraryItem?.id
    },
    serverLibraryItemId() {
      if (!this.isLocal) return this.libraryItem.id
      // Check if local library item is connected to the current server
      if (!this.libraryItem.serverAddress || !this.libraryItem.libraryItemId) return null
      if (this.$store.getters['user/getServerAddress'] === this.libraryItem.serverAddress) {
        return this.libraryItem.libraryItemId
      }
      return null
    },
    pdfWidth() {
      if (this.windowWidth > this.windowHeight) {
        // Landscape
        return this.windowHeight * 0.6
      } else {
        // Portrait
        return this.windowWidth
      }
    },
    pdfHeight() {
      return this.pdfWidth * 1.667
    },
    canGoNext() {
      return this.page < this.numPages
    },
    canGoPrev() {
      return this.page > 1
    },
    userItemProgress() {
      if (this.isLocal) return this.localItemProgress
      return this.serverItemProgress
    },
    localItemProgress() {
      return this.$store.getters['globals/getLocalMediaProgressById'](this.localLibraryItemId)
    },
    serverItemProgress() {
      return this.$store.getters['user/getUserMediaProgress'](this.serverLibraryItemId)
    },
    savedPage() {
      if (!this.keepProgress) return 0

      // Validate ebookLocation is a number
      if (!this.userItemProgress?.ebookLocation || isNaN(this.userItemProgress.ebookLocation)) return 0
      return Number(this.userItemProgress.ebookLocation)
    },
    isPlayerOpen() {
      return this.$store.getters['getIsPlayerOpen']
    },
    ebookUrl() {
      const serverAddress = this.$store.getters['user/getServerAddress']
      return this.isLocal ? this.url : `${serverAddress}${this.url}`
    }
  },
  methods: {
    // The PDF library places the links in the pixels of the page's picture, which has more of them than the screen's layout
    placeLinks(pictureWidth) {
      if (!pictureWidth) return
      const { canvas, annotationLayer } = this.$refs.pdf.$refs
      annotationLayer.style.transform = `scale(${canvas.offsetWidth / pictureWidth})`
    },
    // The PDF library makes plain links, and the browser follows them itself, also when they are dragged. A link within
    // the book needs no address: the library turns the page for it
    disableInsideLinks() {
      const annotationLayer = this.$refs.pdf?.$refs.annotationLayer
      if (!annotationLayer) return
      annotationLayer.querySelectorAll('a[href]').forEach((link) => {
        if (isOutsideLink(link.href)) return
        // Of a link over several lines, the library makes only the first line work
        const { annotationId } = link.parentElement.dataset
        const firstLine = annotationLayer.querySelector(`[data-annotation-id="${annotationId}"] > a`)
        if (firstLine !== link) link.onclick = () => firstLine.onclick?.()
        link.removeAttribute('href')
        link.style.cursor = 'pointer'
        if (link.onclick) keepReachable(link)
      })
    },
    async updateProgress() {
      if (!this.keepProgress) return

      if (!this.numPages) {
        console.error('Num pages not loaded')
        return
      }

      const payload = {
        ebookLocation: String(this.page),
        ebookProgress: Math.max(0, Math.min(1, (Number(this.page) - 1) / Number(this.numPages)))
      }

      // Update local item
      if (this.localLibraryItemId) {
        const localPayload = {
          localLibraryItemId: this.localLibraryItemId,
          ...payload
        }
        const localResponse = await this.$db.updateLocalEbookProgress(localPayload)
        if (localResponse.localMediaProgress) {
          this.$store.commit('globals/updateLocalMediaProgress', localResponse.localMediaProgress)
        }
      }

      // Update server item
      if (this.serverLibraryItemId) {
        this.$nativeHttp.patch(`/api/me/progress/${this.serverLibraryItemId}`, payload).catch((error) => {
          console.error('PdfReader.updateProgress failed:', error)
        })
      }
    },
    // The PDF component gets a book only when it is loaded. It would wait forever for one that was given up,
    // and every later book would wait behind it
    async loadBook(token) {
      this.closeBook()
      const loading = { task: null }
      this.loading = loading // not in data: Vue would make the library's own objects reactive
      this.waitForProgress()
      await lastBookClosed
      if (this.loading !== loading) return // closed or given up in the meantime

      try {
        const params = {
          isEvalSupported: false, // never turn font data from the file into code
          url: this.ebookUrl,
          httpHeaders: {
            Authorization: `Bearer ${token}`
          }
        }
        loading.task = pdf.createLoadingTask(params, {
          onProgress: (status) => this.loading === loading && this.progressEvt(status),
          onPassword: () => {} // Nobody can enter one, so the book is given up like one that does not go on loading
        })
        await loading.task.promise
      } catch (error) {
        if (this.loading === loading) this.error(error)
        return
      }
      if (this.loading !== loading) return

      this.isLoaded = true
      // The library does not say when it has made the links of a page
      this.$nextTick(() => {
        const annotationLayer = this.$refs.pdf?.$refs.annotationLayer
        if (annotationLayer) this.linkObserver.observe(annotationLayer, { childList: true })
      })
    },
    // Also ends the requests of a book that is still loading
    closeBook() {
      clearTimeout(this.stallTimer)
      const task = this.loading?.task
      this.loading = null
      this.isLoaded = false
      if (task) lastBookClosed = task.destroy().catch((error) => console.error('[PdfReader] Failed to close the book', error))
    },
    // The PDF library loads the file itself and would wait forever for a server that stops half way
    waitForProgress() {
      clearTimeout(this.stallTimer)
      this.stallTimer = setTimeout(() => {
        console.error('[PdfReader] Nothing arrived for', NO_PROGRESS_LIMIT, 'ms')
        this.closeBook()
        this.$toast.error(this.$strings.MessageEbookLoadFailed)
      }, NO_PROGRESS_LIMIT)
    },
    progressEvt({ loaded, total }) {
      this.loadedRatio = Math.min(loaded / total, 1)
      // The rest of an open book may go on loading
      if (!this.isLoaded) this.waitForProgress()
    },
    loadedEvt() {
      clearTimeout(this.stallTimer)
      if (this.savedPage && this.savedPage > 0 && this.savedPage <= this.numPages) {
        this.page = this.savedPage
      }
    },
    numPagesLoaded(e) {
      if (!e) return

      this.numPages = e
    },
    prev() {
      if (this.page <= 1) return
      this.page--
      this.updateProgress()
    },
    next() {
      if (this.page >= this.numPages) return
      this.page++
      this.updateProgress()
    },
    async refreshToken() {
      if (this.isRefreshing) return
      this.isRefreshing = true
      // Cannot use axios with this pdf reader so we need to handle the refresh separately
      // Should work on migrating to a different pdf reader in the future
      const serverConnectionConfigId = this.$store.getters['user/getServerConnectionConfigId']
      const newAccessToken = await this.$store.dispatch('user/refreshToken')
      this.isRefreshing = false
      if (this._isDestroyed) return // The book was closed in the meantime
      // The user may have switched servers in the meantime
      if (this.$store.getters['user/getServerConnectionConfigId'] !== serverConnectionConfigId) return
      if (!newAccessToken) {
        this.$toast.error(this.$strings.MessageEbookLoadFailed)
        return
      }

      this.loadBook(newAccessToken)
    },
    async error(err) {
      if (!this.loading) return // A book that is closed has nothing more to say
      // The library draws a page again when its size is not right yet, and reports the drawing it gave up
      if (err instanceof RenderingCancelledException) return // spelling: allow
      clearTimeout(this.stallTimer)
      if (err && err.status === 401) {
        console.log('Received 401 error, refreshing token')
        await this.refreshToken()
        return
      }
      console.error(err)
      this.$toast.error(this.$strings.MessageEbookLoadFailed)
    },
    screenOrientationChange() {
      this.windowWidth = window.innerWidth
      this.windowHeight = window.innerHeight
      // The library draws the page again only when its size changes a lot
      this.$nextTick(() => {
        const canvas = this.$refs.pdf?.$refs.canvas
        if (canvas) this.placeLinks(canvas.width)
      })
    }
  },
  mounted() {
    this.windowWidth = window.innerWidth
    this.windowHeight = window.innerHeight

    if (screen.orientation) {
      // Not available on ios
      screen.orientation.addEventListener('change', this.screenOrientationChange)
    } else {
      document.addEventListener('orientationchange', this.screenOrientationChange)
    }
    window.addEventListener('resize', this.screenOrientationChange)

    this.linkObserver = new MutationObserver(this.disableInsideLinks)
    this.loadBook(this.userToken)
  },
  beforeDestroy() {
    this.linkObserver.disconnect()
    this.closeBook()
    if (screen.orientation) {
      // Not available on ios
      screen.orientation.removeEventListener('change', this.screenOrientationChange)
    } else {
      document.removeEventListener('orientationchange', this.screenOrientationChange)
    }
    window.removeEventListener('resize', this.screenOrientationChange)
  }
}
</script>

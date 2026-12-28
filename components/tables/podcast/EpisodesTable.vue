<template>
  <div class="w-full" @focusin="showMoreRows">
    <!-- Podcast episode downloads queue -->
    <div v-if="episodeDownloadsQueued.length" class="px-4 py-2 my-2 bg-info bg-opacity-40 text-sm font-semibold rounded-md text-fg relative w-full">
      <div class="flex items-center">
        <p class="text-sm py-1">{{ $getString('MessageEpisodesQueuedForDownload', [episodeDownloadsQueued.length]) }}</p>
        <div class="flex-grow" />
        <span v-if="isAdminOrUp" class="material-symbols text-xl ml-3 cursor-pointer" @click="clearDownloadQueue">close</span>
      </div>
    </div>

    <!-- Podcast episodes currently downloading -->
    <div v-if="episodesDownloading.length" class="px-4 py-2 my-2 bg-success bg-opacity-20 text-sm font-semibold rounded-md text-fg relative w-full">
      <div v-for="episode in episodesDownloading" :key="episode.id" class="flex items-center">
        <widgets-loading-spinner />
        <p class="text-sm py-1 pl-4">{{ $strings.MessageDownloadingEpisode }} "{{ episode.episodeDisplayTitle }}"</p>
      </div>
    </div>

    <div class="flex items-center">
      <p class="text-lg mb-1 font-semibold">{{ $strings.HeaderEpisodes }} ({{ episodesFiltered.length }})</p>

      <div class="flex-grow" />

      <button v-if="isAdminOrUp && !fetchingRSSFeed" class="outline:none mx-1 pt-0.5 relative" @click="searchEpisodes">
        <span class="material-symbols text-xl text-fg">search</span>
      </button>
      <widgets-loading-spinner v-else-if="fetchingRSSFeed" class="mx-1" />

      <button class="outline:none mx-3 pt-0.5 relative" @click="showFilters">
        <span class="material-symbols text-xl text-fg">filter_alt</span>
        <div v-show="filterKey !== 'all' && episodesAreFiltered" class="absolute top-0 right-0 w-1.5 h-1.5 rounded-full bg-success border border-green-300 shadow-sm z-10 pointer-events-none" />
      </button>

      <div tabindex="0" class="flex items-center border border-white border-opacity-25 rounded px-2 cursor-pointer" @click="clickSort" @keydown.enter.prevent="clickSort">
        <p class="text-sm text-fg">{{ sortText }}</p>
        <span class="material-symbols ml-1 text-fg">{{ sortDesc ? 'arrow_drop_down' : 'arrow_drop_up' }}</span>
      </div>
    </div>

    <template v-for="episode in episodesShown">
      <tables-podcast-episode-row ref="rows" :episode="episode" :item-progress="progressMap[episode.id]" :local-episode="localEpisodeMap[episode.id]" :library-item-id="libraryItemId" :local-library-item-id="localLibraryItemId" :is-local="isLocal" :sort-key="sortKey" :key="episode.id" @addToPlaylist="addEpisodeToPlaylist" />
    </template>

    <!-- Huhhh?
        Without anything below the template it will not re-render -->
    <p ref="end">&nbsp;</p>

    <modals-dialog v-model="showFiltersModal" title="Episode Filter" :items="filterItems" :selected="filterKey" @action="setFilter" />

    <modals-podcast-episodes-feed-modal v-model="showPodcastEpisodeFeed" :library-item="libraryItem" :episodes="podcastFeedEpisodes" />

    <modals-order-modal v-model="showSortModal" :order-by.sync="sortKey" :descending.sync="sortDesc" episodes />
  </div>
</template>

<script>
import { Dialog } from '@capacitor/dialog'

// Rows drawn at first, and added each time the user gets near the last one
const ROWS_PER_STEP = 50
// How far ahead rows are drawn: this many screens below the one in view
const SCREENS_AHEAD = 2

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export default {
  props: {
    libraryItem: {
      type: Object,
      default: () => {}
    },
    episodes: {
      type: Array,
      default: () => []
    },
    localLibraryItemId: String,
    localEpisodes: {
      type: Array,
      default: () => []
    },
    isLocal: Boolean // If is local then episodes and libraryItemId are local, otherwise local is passed in localLibraryItemId and localEpisodes
  },
  data() {
    // The page goes back to where the user left it, so the rows down to there have to be drawn
    const lastVisit = this.$store.state.lastItemScrollData
    const rowsLastVisit = (lastVisit.id === this.libraryItem?.id && lastVisit.episodeRows) || 0
    return {
      numRows: Math.max(ROWS_PER_STEP, rowsLastVisit),
      scrollContainer: null,
      episodesCopy: [],
      showFiltersModal: false,
      showSortModal: false,
      sortKey: 'publishedAt',
      sortDesc: this.libraryItem?.media?.metadata?.type === 'episodic',
      filterKey: this.$route.query['episodefilter'] === 'downloaded' ? 'downloaded' : 'incomplete',
      fetchingRSSFeed: false,
      podcastFeedEpisodes: [],
      showPodcastEpisodeFeed: false,
      episodesDownloading: [],
      episodeDownloadsQueued: []
    }
  },
  watch: {
    episodes: {
      immediate: true,
      handler() {
        this.init()
      }
    },
    // When episodes go from the list, no row may come at its end in the same step: Vue would then move every row
    // between, and the browser would scroll along. showMoreRows adds it afterwards. Runs before the filterKey one below
    episodesFiltered(episodes, before) {
      const ids = new Set(episodes.map((ep) => ep.id))
      const drawn = before.slice(0, this.numRows)
      const staying = drawn.filter((ep) => ids.has(ep.id))
      this.numRows += this.countNewBefore(staying[staying.length - 1], before) - (drawn.length - staying.length)
      if (this.$store.state.isAndroidTv) this.keepFocusInList(before, ids)
    },
    sortKey: 'showFirstRows',
    sortDesc: 'showFirstRows',
    filterKey: 'showFirstRows'
  },
  computed: {
    isAdminOrUp() {
      return this.$store.getters['user/getIsAdminOrUp']
    },
    socketConnected() {
      return this.$store.state.socketConnected
    },
    libraryItemId() {
      return this.libraryItem?.id || null
    },
    media() {
      return this.libraryItem?.media || {}
    },
    mediaMetadata() {
      return this.media.metadata || {}
    },
    episodesAreFiltered() {
      return this.episodesFiltered.length !== this.episodesCopy.length
    },
    episodeSortItems() {
      return [
        {
          text: this.$strings.LabelPubDate,
          value: 'publishedAt'
        },
        {
          text: this.$strings.LabelTitle,
          value: 'title'
        },
        {
          text: this.$strings.LabelSeason,
          value: 'season'
        },
        {
          text: this.$strings.LabelEpisode,
          value: 'episode'
        },
        {
          text: this.$strings.LabelFilename,
          value: 'audioFile.metadata.filename'
        }
      ]
    },
    filterItems() {
      return [
        {
          text: this.$strings.LabelShowAll,
          value: 'all'
        },
        {
          text: this.$strings.LabelIncomplete,
          value: 'incomplete'
        },
        {
          text: this.$strings.LabelInProgress,
          value: 'inProgress'
        },
        {
          text: this.$strings.LabelComplete,
          value: 'complete'
        },
        {
          text: this.$strings.LabelDownloaded,
          value: 'downloaded'
        }
      ]
    },
    episodesFiltered() {
      return this.episodesCopy.filter((ep) => {
        if (this.filterKey === 'downloaded') {
          return !!this.localEpisodeMap[ep.id]
        }
        var mediaProgress = this.progressMap[ep.id]
        if (this.filterKey === 'incomplete') {
          return !mediaProgress?.isFinished
        } else if (this.filterKey === 'complete') {
          return mediaProgress?.isFinished
        } else if (this.filterKey === 'inProgress') {
          return mediaProgress && !mediaProgress.isFinished
        } else if (this.filterKey === 'all') {
          return true
        }
        return true
      })
    },
    episodesSorted() {
      return this.episodesFiltered.sort((a, b) => {
        let aValue
        let bValue

        if (this.sortKey.includes('.')) {
          const getNestedValue = (ob, s) => s.split('.').reduce((o, k) => o?.[k], ob)
          aValue = getNestedValue(a, this.sortKey)
          bValue = getNestedValue(b, this.sortKey)
        } else {
          aValue = a[this.sortKey]
          bValue = b[this.sortKey]
        }

        // Sort episodes with no pub date as the oldest
        if (this.sortKey === 'publishedAt') {
          if (!aValue) aValue = Number.MAX_VALUE
          if (!bValue) bValue = Number.MAX_VALUE
        }

        if (this.sortDesc) {
          return collator.compare(String(bValue), String(aValue))
        }
        return collator.compare(String(aValue), String(bValue))
      })
    },
    episodesShown() {
      return this.episodesSorted.slice(0, this.numRows)
    },
    // Map of the user's progress in these episodes, so that not every episode has to search the whole list
    progressMap() {
      const map = {}
      if (this.isLocal) {
        this.$store.state.globals.localMediaProgress.forEach((lmp) => {
          if (lmp.localLibraryItemId === this.libraryItemId && !map[lmp.localEpisodeId]) map[lmp.localEpisodeId] = lmp
        })
      } else {
        this.$store.state.user.user?.mediaProgress?.forEach((mp) => {
          if (mp.libraryItemId === this.libraryItemId && !map[mp.episodeId]) map[mp.episodeId] = mp
        })
      }
      return map
    },
    // Map of local episodes where server episode id is key
    localEpisodeMap() {
      var epmap = {}
      this.localEpisodes.forEach((localEp) => {
        if (localEp.serverEpisodeId) {
          epmap[localEp.serverEpisodeId] = localEp
        }
      })
      return epmap
    },
    sortText() {
      if (!this.sortKey) return ''
      const _sel = this.episodeSortItems.find((i) => i.value === this.sortKey)
      return _sel?.text || ''
    }
  },
  methods: {
    async clearDownloadQueue() {
      const { value } = await Dialog.confirm({
        title: this.$strings.HeaderConfirm,
        message: this.$strings.MessageConfirmDeleteEpisodeDownloadQueue
      })

      if (value) {
        this.$nativeHttp
          .get(`/api/podcasts/${this.libraryItemId}/clear-queue`)
          .then(() => {
            this.$toast.success('Episode download queue cleared')
            this.episodeDownloadQueued = []
          })
          .catch((error) => {
            console.error('Failed to clear queue', error)
            this.$toast.error('Failed to clear queue')
          })
      }
    },
    async searchEpisodes() {
      if (!this.socketConnected) {
        return this.$toast.error(this.$strings.MessageNoNetworkConnection)
      }

      if (!this.mediaMetadata.feedUrl) {
        return this.$toast.error('Podcast does not have an RSS Feed')
      }
      this.fetchingRSSFeed = true
      const payload = await this.$nativeHttp.post(`/api/podcasts/feed`, { rssFeed: this.mediaMetadata.feedUrl }).catch((error) => {
        console.error('Failed to get feed', error)
        this.$toast.error('Failed to get podcast feed')
        return null
      })
      this.fetchingRSSFeed = false
      if (!payload) return

      console.log('Podcast feed', payload)
      const podcastfeed = payload.podcast
      if (!podcastfeed.episodes || !podcastfeed.episodes.length) {
        this.$toast.info('No episodes found in RSS feed')
        return
      }

      this.podcastFeedEpisodes = podcastfeed.episodes
      this.showPodcastEpisodeFeed = true
    },
    addEpisodeToPlaylist(episode) {
      this.$store.commit('globals/setSelectedPlaylistItems', [{ libraryItem: this.libraryItem, episode }])
      this.$store.commit('globals/setShowPlaylistsAddCreateModal', true)
    },
    setFilter(filter) {
      this.filterKey = filter
      this.showFiltersModal = false
    },
    showFilters() {
      this.showFiltersModal = true
    },
    clickSort() {
      this.showSortModal = true
    },
    showFirstRows() {
      this.numRows = ROWS_PER_STEP
    },
    // Where the rows have to reach to, on the screen
    getEndOfReach() {
      const { bottom, height } = this.scrollContainer.getBoundingClientRect()
      return bottom + height * SCREENS_AHEAD
    },
    // Runs at every scroll and every move of the focus, and again after rows were drawn. The focus counts by itself:
    // with a held button on a slow TV many key presses come before the next scroll event.
    showMoreRows() {
      if (this.numRows >= this.episodesSorted.length || !this.scrollContainer?.clientHeight) return
      if (this.$refs.end.getBoundingClientRect().top < this.getEndOfReach()) this.numRows += ROWS_PER_STEP
    },
    // New episodes in front of the last row must not push it out of the list: it can have the focus
    countNewBefore(last, before) {
      if (!last) return 0
      const had = new Set(before.map((ep) => ep.id))
      const end = this.episodesSorted.findIndex((ep) => ep.id === last.id)
      return this.episodesSorted.slice(0, end).filter((ep) => !had.has(ep.id)).length
    },
    // When the episode with the focus goes from the list, the one that takes its place gets the focus, or else the last one
    keepFocusInList(before, ids) {
      const focusedRow = this.$refs.rows?.find((row) => row.$el.contains(document.activeElement))
      if (!focusedRow || ids.has(focusedRow.episode.id)) return
      const place = before.findIndex((ep) => ep.id === focusedRow.episode.id)
      const stays = (ep) => ids.has(ep.id)
      const next = before.slice(place).find(stays) || before.slice(0, place).reverse().find(stays)
      if (!next) return
      this.$nextTick(() => {
        const title = document.getElementById(`episode-${next.id}`)
        title?.focus({ preventScroll: true })
        title?.scrollIntoView({ block: 'nearest' })
      })
    },
    // How many rows are needed to show the page as it is now
    getNumRowsInReach() {
      const end = this.getEndOfReach()
      return (this.$refs.rows || []).filter((row) => row.$el.getBoundingClientRect().top < end).length
    },
    init() {
      this.episodesCopy = this.episodes.map((ep) => {
        return { ...ep }
      })
    },
    episodeDownloadQueued(episodeDownload) {
      if (episodeDownload.libraryItemId === this.libraryItemId) {
        this.episodeDownloadsQueued.push(episodeDownload)
      }
    },
    episodeDownloadStarted(episodeDownload) {
      if (episodeDownload.libraryItemId === this.libraryItemId) {
        this.episodeDownloadsQueued = this.episodeDownloadsQueued.filter((d) => d.id !== episodeDownload.id)
        this.episodesDownloading.push(episodeDownload)
      }
    },
    episodeDownloadFinished(episodeDownload) {
      if (episodeDownload.libraryItemId === this.libraryItemId) {
        this.episodeDownloadsQueued = this.episodeDownloadsQueued.filter((d) => d.id !== episodeDownload.id)
        this.episodesDownloading = this.episodesDownloading.filter((d) => d.id !== episodeDownload.id)
      }
    }
  },
  mounted() {
    this.scrollContainer = this.$el.closest('#item-page')
    this.scrollContainer.addEventListener('scroll', this.showMoreRows, { passive: true })
    this.showMoreRows()
    this.$socket.$on('episode_download_queued', this.episodeDownloadQueued)
    this.$socket.$on('episode_download_started', this.episodeDownloadStarted)
    this.$socket.$on('episode_download_finished', this.episodeDownloadFinished)
  },
  updated() {
    this.showMoreRows()
  },
  beforeDestroy() {
    this.scrollContainer.removeEventListener('scroll', this.showMoreRows)
    this.$socket.$off('episode_download_queued', this.episodeDownloadQueued)
    this.$socket.$off('episode_download_started', this.episodeDownloadStarted)
    this.$socket.$off('episode_download_finished', this.episodeDownloadFinished)
  }
}
</script>

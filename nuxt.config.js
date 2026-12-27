const fs = require('fs')
const path = require('path')
const pkg = require('./package.json')

export default {
  ssr: false,
  target: 'static',
  telemetry: false,
  env: {
    PROD: '1',
    ANDROID_APP_URL: 'https://play.google.com/store/apps/details?id=com.audiobookshelf.app',
    IOS_APP_URL: ''
  },

  publicRuntimeConfig: {
    // The release workflow sets the fork's own version; every other build shows upstream's.
    version: process.env.ABS_TV_VERSION || pkg.version
  },

  head: {
    title: 'Audiobookshelf',
    htmlAttrs: {
      lang: 'en'
    },
    meta: [{ charset: 'utf-8' }, { name: 'viewport', content: 'viewport-fit=cover, width=device-width, initial-scale=1, user-scalable=no, maximum-scale=1' }, { hid: 'description', name: 'description', content: '' }, { name: 'format-detection', content: 'telephone=no' }],
    script: [
      {
        src: '/libs/sortable.js'
      }
    ],
    link: [{ rel: 'icon', type: 'image/x-icon', href: '/favicon.ico' }]
  },

  css: ['@/assets/tailwind.css', '@/assets/app.css', '@/assets/css/tv-focus.css'],

  plugins: ['@/plugins/server.js', '@/plugins/db.js', '@/plugins/localStore.js', '@/plugins/init.client.js', '@/plugins/axios.js', '@/plugins/capacitor/index.js', '@/plugins/capacitor/AbsAudioPlayer.js', '@/plugins/nativeHttp.js', '@/plugins/toast.js', '@/plugins/constants.js', '@/plugins/haptics.js', '@/plugins/i18n.js', { src: '@/plugins/tv/index.js', mode: 'client' }],

  components: true,

  modules: ['@nuxtjs/axios'],

  axios: {},

  hooks: {
    // The packages that are in the bundle, for scripts/third-party-notices.mjs. The list goes into the build folder,
    // so a build that is skipped because nothing changed still has it.
    'build:compiled'({ name, stats }) {
      if (name !== 'client') return
      const folders = new Set()
      const add = ({ resource, modules = [] }) => {
        const folder = resource && path.relative(__dirname, resource.split('?')[0]).replace(/\\/g, '/').match(/^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^./][^/]*/)
        if (folder) folders.add(folder[0])
        modules.forEach(add)
      }
      const addAll = ({ modules, children }) => {
        modules.forEach(add)
        children.forEach(addAll)
      }
      addAll(stats.compilation)
      fs.writeFileSync(path.resolve(stats.compilation.outputOptions.path, '../../third-party-packages.json'), JSON.stringify([...folders].sort(), null, 2) + '\n')
    },
    // The app carries its own license and those of the parts by others.
    'generate:done'({ distPath }) {
      for (const file of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) fs.copyFileSync(path.join(__dirname, file), path.join(distPath, file))
    }
  },

  build: {
    postcss: {
      postcssOptions: {
        plugins: {
          tailwindcss: {},
          autoprefixer: {}
        }
      }
    },
    babel: {
      plugins: [['@babel/plugin-proposal-private-property-in-object', { loose: true }]]
    }
  }
}

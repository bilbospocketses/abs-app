export const NO_PROGRESS_LIMIT = 60000

/**
 * Ends an axios request when nothing arrives for a while. A slow download that goes on is left alone.
 *
 * @param {import('axios').AxiosRequestConfig} config of the request, is changed
 * @param {number} [limit] time without progress, in milliseconds
 * @returns {() => void} to call when the request has ended
 */
export function endWhenStalled(config, limit = NO_PROGRESS_LIMIT) {
  const controller = new AbortController()
  const onDownloadProgress = config.onDownloadProgress
  let timer = null
  const waitAgain = () => {
    clearTimeout(timer)
    timer = setTimeout(() => controller.abort(), limit)
  }

  config.signal = controller.signal
  config.onDownloadProgress = (event) => {
    waitAgain()
    onDownloadProgress?.(event)
  }
  waitAgain()

  return () => {
    clearTimeout(timer)
    config.onDownloadProgress = onDownloadProgress
  }
}

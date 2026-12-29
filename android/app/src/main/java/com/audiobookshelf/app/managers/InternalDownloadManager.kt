package com.audiobookshelf.app.managers

import android.util.Log
import java.io.*
import java.util.concurrent.TimeUnit
import okhttp3.*

/**
 * Manages the internal download process.
 *
 * @property outputStream The output stream to write the downloaded data.
 * @property progressCallback The callback to report download progress.
 */
class InternalDownloadManager(
        private val outputStream: FileOutputStream,
        private val progressCallback: DownloadItemManager.InternalProgressCallback
) : AutoCloseable {

  private val tag = "InternalDownloadManager"
  private val client: OkHttpClient =
          OkHttpClient.Builder().connectTimeout(30, TimeUnit.SECONDS).build()
  private val writer = BinaryFileWriter(outputStream, progressCallback)

  /**
   * Downloads a file from the given URL.
   *
   * @param url The URL to download the file from.
   * @throws IOException If an I/O error occurs.
   */
  @Throws(IOException::class)
  fun download(url: String) {
    val loggedUrl = url.substringBefore("?") // The rest contains the login
    val request: Request =
            try {
              Request.Builder().url(url).addHeader("Accept-Encoding", "identity").build()
            } catch (e: IllegalArgumentException) {
              Log.e(tag, "Download URL $loggedUrl is not valid", e)
              return finish(true)
            }
    // A file of a server saved with https is only loaded over https
    val callClient =
            if (request.isHttps) client.newBuilder().followSslRedirects(false).build() else client
    callClient.newCall(request)
            .enqueue(
                    object : Callback {
                      override fun onFailure(call: Call, e: IOException) {
                        Log.e(tag, "Download URL $loggedUrl FAILED", e)
                        finish(true)
                      }

                      override fun onResponse(call: Call, response: Response) {
                        if (response.code == 401) {
                          response.close()
                          Log.e(tag, "Download URL $loggedUrl was refused, the login may have expired")
                          closeFile()
                          return progressCallback.onAuthError()
                        }
                        // OkHttp does not call onFailure once a response has arrived, so a
                        // connection lost or a disk full part-way has to be reported here
                        val failed = try {
                          response.use {
                            // The body of an error answer is not the file, and a 204 has none
                            if (it.code != 200) throw IOException("Server answered ${it.code}")
                            // The sign-in page of a hotel network also comes with 200. The server names the file it sends
                            val isPage = it.header("Content-Type").orEmpty().startsWith("text/html", ignoreCase = true)
                            if (isPage && it.header("Content-Disposition") == null) throw IOException("Got a web page instead of the file")
                            val responseBody = it.body ?: throw IOException("Response doesn't contain a file")
                            // Negative if the server named none, or one that does not count
                            val length = responseBody.contentLength().takeIf { it >= 0L }
                            val written = writer.write(responseBody.byteStream(), length ?: 0L)
                            // Over HTTP/2 an answer that ends too early looks like a complete one
                            if (length != null && written != length) {
                              throw IOException("Got $written of $length bytes")
                            }
                          }
                          false
                        } catch (e: Exception) {
                          Log.e(tag, "Download URL $loggedUrl broke off", e)
                          true
                        }
                        finish(failed)
                      }
                    }
            )
  }

  /** Closes the file, then reports the end of the download. A file that fails to close is not complete. */
  private fun finish(failed: Boolean) {
    val closed = closeFile()
    progressCallback.onComplete(failed || !closed)
  }

  private fun closeFile(): Boolean {
    return try {
      close()
      true
    } catch (e: Exception) {
      Log.e(tag, "Closing the downloaded file failed", e)
      false
    }
  }

  /**
   * Closes the download manager and releases resources.
   *
   * @throws Exception If an error occurs during closing.
   */
  @Throws(Exception::class)
  override fun close() {
    writer.close()
  }
}

/**
 * Writes binary data to an output stream.
 *
 * @property outputStream The output stream to write the data to.
 * @property progressCallback The callback to report write progress.
 */
class BinaryFileWriter(
        private val outputStream: OutputStream,
        private val progressCallback: DownloadItemManager.InternalProgressCallback
) : AutoCloseable {

  /**
   * Writes data from the input stream to the output stream.
   *
   * @param inputStream The input stream to read the data from.
   * @param length The total length of the data to be written.
   * @return The total number of bytes written.
   * @throws IOException If an I/O error occurs.
   */
  @Throws(IOException::class)
  fun write(inputStream: InputStream, length: Long): Long {
    BufferedInputStream(inputStream).use { input ->
      val dataBuffer = ByteArray(CHUNK_SIZE)
      var totalBytes: Long = 0
      var readBytes: Int
      while (input.read(dataBuffer).also { readBytes = it } != -1) {
        totalBytes += readBytes
        outputStream.write(dataBuffer, 0, readBytes)
        progressCallback.onProgress(totalBytes, if (length > 0L) (totalBytes * 100L) / length else 0L)
      }
      return totalBytes
    }
  }

  /**
   * Closes the writer and releases resources.
   *
   * @throws IOException If an error occurs during closing.
   */
  @Throws(IOException::class)
  override fun close() {
    outputStream.close()
  }

  companion object {
    private const val CHUNK_SIZE = 8192 // Increased chunk size for better performance
  }
}

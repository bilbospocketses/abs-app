package com.audiobookshelf.app.plugins

import com.capacitorjs.plugins.dialog.Dialog
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "AbsDialog")
class AbsDialog : Plugin() {
  /**
   * The message of @capacitor/dialog, which gives the same answer for its Cancel button as for Back
   * or a tap beside the message. Here "canceled" is true for the last two.
   */
  @PluginMethod
  fun confirm(call: PluginCall) {
    val message = call.getString("message") ?: return call.reject("Please provide a message for the dialog")
    if (activity.isFinishing) return call.reject("App is finishing")

    Dialog.confirm(activity, message, call.getString("title"), call.getString("okButtonTitle"), call.getString("cancelButtonTitle")) { value, canceled, _ ->
      call.resolve(JSObject().put("value", value).put("canceled", canceled))
    }
  }
}

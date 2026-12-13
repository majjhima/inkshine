package dev.inkshine.app

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

data class TermuxCommandResult(
  val exitCode: Int?,
  val stdout: String,
  val stderr: String,
  val errCode: Int?,
  val errMsg: String,
)

class TermuxResultReceiver : BroadcastReceiver() {
  companion object {
    const val EXTRA_EXECUTION_ID = "dev.inkshine.app.TERMUX_EXECUTION_ID"
    private val nextId = AtomicInteger(1000)
    private val pending = ConcurrentHashMap<Int, AtomicReference<TermuxCommandResult?>>()

    fun nextExecutionId(): Int = nextId.getAndIncrement()

    fun register(executionId: Int): AtomicReference<TermuxCommandResult?> {
      val slot = AtomicReference<TermuxCommandResult?>(null)
      pending[executionId] = slot
      return slot
    }

    fun unregister(executionId: Int) {
      pending.remove(executionId)
    }
  }

  override fun onReceive(context: Context, intent: Intent) {
    val executionId = intent.getIntExtra(EXTRA_EXECUTION_ID, -1)
    if (executionId < 0) return
    val bundle = intent.getBundleExtra("result") ?: return
    val result = TermuxCommandResult(
      exitCode = if (bundle.containsKey("exitCode")) bundle.getInt("exitCode") else null,
      stdout = bundle.getString("stdout") ?: "",
      stderr = bundle.getString("stderr") ?: "",
      errCode = if (bundle.containsKey("err")) bundle.getInt("err") else null,
      errMsg = bundle.getString("errmsg") ?: "",
    )
    pending.remove(executionId)?.set(result)
  }
}

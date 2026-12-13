package dev.inkshine.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

class TermuxControllerTest {
  @Test
  fun buildsSingleLineSetupCommandWithBootstrapUrl() {
    val cmd = TermuxCommandFormatter.buildSetupCommand(41234, "deadbeef")
    assertTrue(cmd.contains("pkg upgrade -y"))
    assertTrue(cmd.contains("pkg install -y nodejs git ripgrep"))
    assertTrue(cmd.contains("printf '\\nallow-external-apps=true\\n'"))
    assertTrue(cmd.contains("http://127.0.0.1:41234/bootstrap/deadbeef/inkshine-host.cjs"))
    assertTrue(cmd.contains("termux-reload-settings"))
    assertTrue(cmd.contains("node -v"))
    assertTrue(cmd.contains("termux-setup-storage"))
  }

  @Test
  fun formatsTermuxExecutionFailuresWithStderrAndErrmsg() {
    val linkerFail = TermuxCommandFormatter.formatExecutionFailure(
      TermuxCommandResult(
        exitCode = 1,
        stdout = "",
        stderr = "CANNOT LINK EXECUTABLE \"node\": library \"libicui18n.so.79\" not found",
        errCode = -1,
        errMsg = "",
      ),
    )
    assertTrue(linkerFail.contains("exit 1"))
    assertTrue(linkerFail.contains("libicui18n.so.79"))

    val termuxErr = TermuxCommandFormatter.formatExecutionFailure(
      TermuxCommandResult(
        exitCode = null,
        stdout = "",
        stderr = "",
        errCode = 1,
        errMsg = "Please set allow-external-apps=true",
      ),
    )
    assertTrue(termuxErr.contains("Termux rejected command"))
    assertTrue(termuxErr.contains("allow-external-apps=true"))

    val silentFail = TermuxCommandFormatter.formatExecutionFailure(
      TermuxCommandResult(
        exitCode = 127,
        stdout = "",
        stderr = "",
        errCode = -1,
        errMsg = "",
      ),
    )
    assertTrue(silentFail.contains("127"))
  }

  @Test
  fun validatesAndNormalizesRemoteHostUrls() {
    assertEquals(
      "https://my-box.tailnet.ts.net:48731",
      TermuxCommandFormatter.normalizeRemoteUrl("  https://my-box.tailnet.ts.net:48731/ "),
    )
    assertEquals(
      "http://100.64.0.12:48731",
      TermuxCommandFormatter.normalizeRemoteUrl("http://100.64.0.12:48731"),
    )
    assertNull(TermuxCommandFormatter.normalizeRemoteUrl(""))
    assertNull(TermuxCommandFormatter.normalizeRemoteUrl("ftp://example.com"))
    assertNull(TermuxCommandFormatter.normalizeRemoteUrl("javascript:alert(1)"))
  }

  @Test
  fun enforcesHttpsOrLoopbackRemoteUrls() {
    assertTrue(TermuxCommandFormatter.isAllowedRemoteUrl("https://box.ts.net"))
    assertTrue(TermuxCommandFormatter.isAllowedRemoteUrl("http://127.0.0.1:48731"))
    assertTrue(TermuxCommandFormatter.isAllowedRemoteUrl("http://localhost:48731"))
    assertTrue(TermuxCommandFormatter.isAllowedRemoteUrl("http://[::1]:48731"))
    assertFalse(TermuxCommandFormatter.isAllowedRemoteUrl("http://100.64.0.12:48731"))
    assertFalse(TermuxCommandFormatter.isAllowedRemoteUrl("http://example.com"))
    assertFalse(TermuxCommandFormatter.isAllowedRemoteUrl("ftp://example.com"))
  }

  @Test
  fun concurrentBootstrapStartAndStopDoesNotCrash() {
    val prevHandler = Thread.getDefaultUncaughtExceptionHandler()
    val uncaught = AtomicReference<Throwable?>(null)
    Thread.setDefaultUncaughtExceptionHandler { _, throwable ->
      uncaught.compareAndSet(null, throwable)
    }

    val server = LoopbackBootstrapServer { "console.log('ok')".toByteArray() }
    try {
      // Concurrent calls to ensureRunning() share one live socket
      val gate = CountDownLatch(1)
      val done = CountDownLatch(8)
      val pairs = Collections.synchronizedList(mutableListOf<Pair<Int, String>>())
      repeat(8) {
        thread {
          try {
            gate.await(5, TimeUnit.SECONDS)
            pairs.add(server.ensureRunning())
          } finally {
            done.countDown()
          }
        }
      }
      gate.countDown()
      assertTrue(done.await(5, TimeUnit.SECONDS))
      assertEquals(8, pairs.size)
      assertEquals(1, pairs.toSet().size)

      // Rapid start/stop cycles must never throw uncaught SocketException on daemon thread
      repeat(15) {
        val t1 = thread { server.ensureRunning() }
        val t2 = thread { server.stop() }
        t1.join(2000)
        t2.join(2000)
      }
      Thread.sleep(100)
      server.stop()
      assertNull("Unexpected uncaught thread exception: ${uncaught.get()}", uncaught.get())
    } finally {
      server.stop()
      Thread.setDefaultUncaughtExceptionHandler(prevHandler)
    }
  }
}

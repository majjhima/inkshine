package dev.inkshine.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PathConfinementTest {
  @Test
  fun normalizesPosixPathsSafely() {
    assertEquals("/notes/sub/readme.md", PathConfinement.normalizePosixPath("/notes/./sub/a/../readme.md"))
    assertEquals("/", PathConfinement.normalizePosixPath("/../../.."))
    assertEquals("a/c", PathConfinement.normalizePosixPath("a\\b\\..\\c"))
  }

  @Test
  fun confinesRelativeAndAbsoluteTargetsInsideRoot() {
    assertEquals("", PathConfinement.relativeInsideRoot("/ws/root", "/ws/root"))
    assertEquals("sub/note.md", PathConfinement.relativeInsideRoot("/ws/root", "sub/note.md"))
    assertEquals("sub/note.md", PathConfinement.relativeInsideRoot("/ws/root", "/ws/root/sub/note.md"))
    assertNull(PathConfinement.relativeInsideRoot("/ws/root", "../secret.txt"))
    assertNull(PathConfinement.relativeInsideRoot("/ws/root", "/ws/other/secret.txt"))
    assertNull(PathConfinement.relativeInsideRoot("/ws/root", "/ws/root-evil/file.md"))
  }

  @Test
  fun confinesMarkdownAssetsInsideDocumentDirectory() {
    val doc = "/saf/abc/Notes/chapter/intro.md"
    assertEquals(
      "/saf/abc/Notes/chapter/img/pic.png",
      PathConfinement.resolveAssetInsideDocDir("/saf/abc/Notes", doc, "img/pic.png"),
    )
    assertEquals(
      "/saf/abc/Notes/chapter/pic.png",
      PathConfinement.resolveAssetInsideDocDir("/saf/abc/Notes", doc, "./pic.png"),
    )
    // Must not escape document directory even if still inside workspace root
    assertNull(
      PathConfinement.resolveAssetInsideDocDir("/saf/abc/Notes", doc, "../root-secret.png"),
    )
    assertNull(
      PathConfinement.resolveAssetInsideDocDir("/saf/abc/Notes", doc, "/etc/passwd"),
    )
  }

  @Test
  fun extractsWikilinksSkippingInlineCode() {
    val md = """
      See [[notes/Alpha|alpha]] and ![[diagram.png]].
      Ignore `[[in-code]]` on this line.
      Second [[Beta#Heading]].
    """.trimIndent()
    val links = PathConfinement.extractWikilinks(md)
    assertEquals(3, links.size)
    assertEquals("notes/Alpha", links[0].first)
    assertEquals(1, links[0].second)
    assertEquals("diagram.png", links[1].first)
    assertEquals("Beta", links[2].first)
    assertEquals(3, links[2].second)
    assertTrue(PathConfinement.isImageExtension("PHOTO.WEBP"))
    assertEquals("image/png", PathConfinement.mimeTypeForFileName("a.PNG"))
  }
}

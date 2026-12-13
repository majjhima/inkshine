package dev.inkshine.app

import org.junit.Assert.assertEquals
import org.junit.Test

class SystemInsetLayoutTest {
  @Test
  fun waydroidFreeformOverlayCaptionPadsTop() {
    val padding = SystemInsetLayout.computeContainerPadding(
      systemLeft = 0,
      systemTop = 0,
      systemRight = 0,
      systemBottom = 0,
      captionTop = 0,
      imeBottom = 0,
      captionOverlayPx = 94,
    )
    assertEquals(ContainerPadding(left = 0, top = 94, right = 0, bottom = 0), padding)
  }

  @Test
  fun api35CaptionInsetAndOverlayDoNotDoublePad() {
    val padding = SystemInsetLayout.computeContainerPadding(
      systemLeft = 0,
      systemTop = 0,
      systemRight = 0,
      systemBottom = 0,
      captionTop = 94,
      imeBottom = 0,
      captionOverlayPx = 94,
    )
    assertEquals(94, padding.top)
  }

  @Test
  fun nonOverlayCaptionReportsZeroOverlap() {
    assertEquals(
      0,
      SystemInsetLayout.computeCaptionOverlapPx(
        captionVisible = true,
        captionBottomInWindow = 94,
        containerTopInWindow = 94,
      ),
    )
    assertEquals(
      0,
      SystemInsetLayout.computeCaptionOverlapPx(
        captionVisible = false,
        captionBottomInWindow = 94,
        containerTopInWindow = 0,
      ),
    )
  }

  @Test
  fun fullscreenPhonePadsStatusAndNavBars() {
    val padding = SystemInsetLayout.computeContainerPadding(
      systemLeft = 0,
      systemTop = 110,
      systemRight = 0,
      systemBottom = 72,
      captionTop = 0,
      imeBottom = 0,
      captionOverlayPx = 0,
    )
    assertEquals(ContainerPadding(left = 0, top = 110, right = 0, bottom = 72), padding)
  }

  @Test
  fun imeOverridesNavigationBarBottomPadding() {
    val padding = SystemInsetLayout.computeContainerPadding(
      systemLeft = 0,
      systemTop = 110,
      systemRight = 0,
      systemBottom = 72,
      captionTop = 0,
      imeBottom = 900,
      captionOverlayPx = 0,
    )
    assertEquals(ContainerPadding(left = 0, top = 110, right = 0, bottom = 900), padding)
  }

  @Test
  fun landscapeDisplayCutoutsArePreserved() {
    val padding = SystemInsetLayout.computeContainerPadding(
      systemLeft = 84,
      systemTop = 40,
      systemRight = 48,
      systemBottom = 36,
      captionTop = 0,
      imeBottom = 0,
      captionOverlayPx = 0,
    )
    assertEquals(ContainerPadding(left = 84, top = 40, right = 48, bottom = 36), padding)
  }
}

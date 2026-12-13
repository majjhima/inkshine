package dev.inkshine.app

data class ContainerPadding(
  val left: Int,
  val top: Int,
  val right: Int,
  val bottom: Int,
)

object SystemInsetLayout {
  fun computeCaptionOverlapPx(
    captionVisible: Boolean,
    captionBottomInWindow: Int,
    containerTopInWindow: Int,
  ): Int {
    if (!captionVisible) return 0
    return (captionBottomInWindow - containerTopInWindow).coerceAtLeast(0)
  }

  fun computeContainerPadding(
    systemLeft: Int,
    systemTop: Int,
    systemRight: Int,
    systemBottom: Int,
    captionTop: Int,
    imeBottom: Int,
    captionOverlayPx: Int,
  ): ContainerPadding {
    return ContainerPadding(
      left = systemLeft.coerceAtLeast(0),
      top = maxOf(0, systemTop, captionTop, captionOverlayPx),
      right = systemRight.coerceAtLeast(0),
      bottom = maxOf(0, systemBottom, imeBottom),
    )
  }
}

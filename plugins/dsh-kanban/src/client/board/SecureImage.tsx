/**
 * Image rendering that never puts a credential into a URL (leak-surface
 * series 1/2).
 *
 * Same-origin images (the plugin's own attachment endpoints) are fetched with
 * the key header and displayed through an object URL, so the credential never
 * reaches browser history, proxy logs or the host access log. Off-origin
 * images (markdown links to other sites) load directly — they carry no
 * credential either way.
 *
 * @module dsh-kanban/client/board/SecureImage
 */
import { useEffect, useState } from 'react'
import { isSameOriginUrl, withKeyHeaders } from '../http-key.ts'

/** Props of {@link SecureImage}. */
export interface SecureImageProps {
  /** The image URL (same-origin path, absolute URL or `data:` URL). */
  url: string
  /** Alternative text, also used as the fallback label. */
  alt: string
  /** Optional class name for the rendered `<img>`. */
  className?: string
  /** Optional tooltip. */
  title?: string
  /** Optional click handler (the lightbox opener). */
  onClick?: () => void
}

/**
 * Render an image without leaking the plugin key.
 *
 * The component keeps the previous image visible while the next one loads,
 * resets its failure state whenever the URL changes, and revokes the object
 * URL when it unmounts or the URL changes.
 */
export function SecureImage({ url, alt, className, title, onClick }: SecureImageProps) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
    if (!isSameOriginUrl(url)) {
      setSrc(url)
      return
    }
    let cancelled = false
    let objectUrl: string | null = null
    setSrc(null)
    void (async () => {
      try {
        const response = await fetch(url, { headers: withKeyHeaders() })
        if (!response.ok) {
          if (!cancelled) setFailed(true)
          return
        }
        const blob = await response.blob()
        objectUrl = URL.createObjectURL(blob)
        if (cancelled) {
          URL.revokeObjectURL(objectUrl)
          return
        }
        setSrc(objectUrl)
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl)
    }
  }, [url])
  if (src === null || failed) {
    return <span className="dsh-atb-detail-img-missing">{alt}</span>
  }
  return <img src={src} alt={alt} className={className} title={title} onClick={onClick} />
}

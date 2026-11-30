import { useState } from 'react'

export default function SmartImage({ src, fallback, alt, className = '', wrapperClassName = '', ...rest }) {
  const [image, setImage] = useState({ src, status: 'loading' })
  if (image.src !== src) setImage({ src, status: 'loading' })

  return (
    <span className={`smart-img ${wrapperClassName}`} data-status={image.status}>
      <img
        src={image.src}
        alt={alt}
        className={`smart-img__el ${className}`}
        loading="lazy"
        decoding="async"
        onLoad={() => setImage((current) => ({ ...current, status: 'ready' }))}
        onError={() => {
          if (fallback && image.src !== fallback) {
            setImage({ src: fallback, status: 'loading' })
          } else {
            setImage((current) => ({ ...current, status: 'error' }))
          }
        }}
        {...rest}
      />
    </span>
  )
}